import { Product, Customer, Service } from '../../models/index.js';
import * as desk from '../../services/service.service.js';
import * as billing from '../../services/billing.service.js';
import { moveStock } from '../../services/stock.service.js';
import { setSetting } from '../../services/settings.service.js';
import { localDate } from '../../services/helpers.js';
import * as J from './jobs.service.js';
import * as M from './materials.service.js';
import * as W from './warranty.service.js';
import { CONFIG_KEY, confirm } from './ops.service.js';
import { FieldCollection, MaterialIssue } from './model.js';
import { due } from './common.js';

const day = (n) => localDate('Asia/Kolkata', new Date(Date.now() + n * 864e5));
const at = (n, hhmm) => new Date(`${day(n)}T${hhmm}:00+05:30`);

/** Demo data: technician jobs in every workflow state, materials, issues, collections and warranty cases. */
export async function seed({ tenant, users, ctxFor }) {
  const admin = await ctxFor(users.admin);
  const tech = await ctxFor(users.tech);
  const tech2 = await ctxFor(users.tech2);
  const t = (u) => String(u._id);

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
    jobTypes: ['Installation', 'Cabling', 'Commissioning', 'Shifting', 'Site survey'],
    productIds: [pid('CAM-D2'), pid('NVR-8'), pid('BIO-1'), pid('cable')],
    overdueDays: 15,
  });

  const custs = await Customer.find({ tenantId: tenant._id }).sort({ createdAt: 1 }).limit(9);
  if (custs.length < 6) return;
  const c = (i) => String(custs[i]._id);
  const ticket = async (data, techUser, helperUser) => {
    const s = await desk.create(admin, { priority: 'Normal', ...data });
    await desk.assign(admin, s._id, { technicianId: t(techUser), helperId: helperUser ? t(helperUser) : null });
    return String(s._id);
  };
  const site = { lat: 13.0604, lng: 80.2496, accuracy: 15 };

  // tech@ — today: new job with material issued
  const a = await ticket({ customerId: c(0), kind: 'Job', issueType: 'Installation', description: 'Install 4 dome cameras at the godown entrance and billing counter.', charges: 350000, scheduledAt: at(0, '11:00') }, users.tech, users.tech2);
  await M.issueDirect(admin, a, { items: [{ productId: pid('CAM-D2'), qty: 4 }, { productId: pid('cable'), qty: 60 }] });

  // tech@ — in progress, extra charge and a pending discount request
  const b = await ticket({ customerId: c(1), kind: 'Service', issueType: 'Repair', description: 'NVR shows no signal on channels 5–8. Customer suspects cable damage.', charges: 150000, scheduledAt: at(0, '09:30') }, users.tech);
  await M.issueDirect(admin, b, { items: [{ productId: pid('cable'), qty: 30 }] });
  await J.start(tech, b, site);
  await M.usage(tech, b, { items: [{ id: String((await Service.findOne({ tenantId: tenant._id, _id: b })).materials[0]._id), used: 25 }] });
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
  await J.review(tech2, e, { rating: 5, comment: 'Quick and neat work.' });
  await J.done(tech2, e, { resolution: 'New device installed, staff enrolled and data sync checked.' });
  const issue = await MaterialIssue.findOne({ tenantId: tenant._id, serviceId: e });
  if (issue) {
    await M.giveReason(tech2, String(issue._id), { kind: 'lost', note: 'Left the cable bundle at the site; customer could not find it later.' });
    await M.decide(admin, String(issue._id), { action: 'deduct', deductions: [{ userId: t(users.tech2), amount: 9000 }, { userId: t(users.tech), amount: 5000 }], note: 'Split 60/40 between technician and helper.' });
  }
  const eFresh = await Service.findOne({ tenantId: tenant._id, _id: e });
  if (due(eFresh) > 0) await J.settle(tech2, e, { amount: due(eFresh), mode: 'Cash' });
  await Service.updateOne({ tenantId: tenant._id, _id: e }, { $set: { startedAt: at(-2, '12:10'), doneAt: at(-2, '14:05'), completedAt: at(-2, '14:20') } });

  // tech2@ — in progress with a partial UPI collection (already confirmed by accounts) and an upcoming job
  const g = await ticket({ customerId: c(5), kind: 'Job', issueType: 'Commissioning', description: 'Configure remote viewing on customer phones and set recording schedule.', charges: 250000, scheduledAt: at(0, '14:30') }, users.tech2);
  await J.start(tech2, g, { lat: 10.7905, lng: 78.7047, accuracy: 30 });
  const paid = await J.settle(tech2, g, { amount: 100000, mode: 'UPI', reference: 'UPI 4521 7788 1203' });
  const fc = await FieldCollection.findOne({ tenantId: tenant._id, paymentId: paid.payment._id });
  if (fc) await confirm(admin, { ids: [String(fc._id)] });
  await ticket({ customerId: c(0), kind: 'Service', issueType: 'AMC Visit', description: 'Quarterly AMC check of all cameras and the NVR.', charges: 0, scheduledAt: at(1, '10:30') }, users.tech2);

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
  await W.payPartner(admin, String(hik._id), { amount: 110000, mode: 'Bank transfer', reference: 'NEFT 22019', paidOn: day(-3), caseId: id3 });
  await W.customerPayment(admin, id3, { amount: 180000, mode: 'UPI', reference: 'UPI 7781' });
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
}
