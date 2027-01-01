import { User, Role, Customer, Product } from '../../models/index.js';
import { tenantStore } from '../../utils/tenantContext.js';
import { Vendor, Purchase, BillingProfile } from '../billing-plus/model.js';
import { overdueInvoices } from '../billing-plus/balances.js';
import { TradePartner, TradeLink } from './model.js';
import { PARTNER_ROLE } from '../../config/permissions.js';
import { sendFromCompany, dispatchTransfer, receiveTransfer, sellToDealer, recordTradePayment } from './trade.js';
import { createOrder } from './orders.js';
import { createRetailSale } from './retail.js';
import { savePolicy, raiseClaim, forwardClaim } from './warranty.js';
import { setLowAt } from './portal.js';
import { seedRewards } from '../rewards/seed.js';

/**
 * Demo data (a new local demo company only):
 *  - one vendor with a partner portal login, vendor@demo.local: the demo vendor with the most bills,
 *    so the portal shows bills, payments and a statement (the buying module's demo orders follow);
 *  - a distributor and a dealer made from two of the demo business customers, with the logins
 *    distributor@demo.local and dealer@demo.local, and their trade made through the same services
 *    the screens use (each portal step under the partner guard, as a real portal request is): the
 *    company's invoice of opening stock with serial numbers, dispatched and received; the
 *    distributor's sale to the dealer; a retail bill (the warranty starts); a payment; a warranty
 *    claim passed on to the company; open orders; a shipment still on its way; a low-stock level.
 * All with the demo password. Names are the demo customers' own sample names.
 */
export async function seed({ tenant, users, ctxFor }) {
  const tenantId = tenant._id;
  const admin = users.admin?._id && await User.findOne({ tenantId, _id: users.admin._id }).select('passwordHash');
  if (!admin?.passwordHash) return;
  const role = await Role.findOneAndUpdate(
    { tenantId, key: PARTNER_ROLE },
    { $setOnInsert: { tenantId, key: PARTNER_ROLE, name: 'Partner portal', system: true, scope: 'own', permissions: [], worksLike: null } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  );
  await seedVendor({ tenantId, users, passwordHash: admin.passwordHash, roleId: role._id });
  if (ctxFor) await seedNetwork({ tenantId, users, ctxFor, passwordHash: admin.passwordHash, roleId: role._id });
}

async function seedVendor({ tenantId, users, passwordHash, roleId }) {
  const email = 'vendor@demo.local';
  if (await User.exists({ email }).setOptions({ crossTenant: true })) return;
  const [top] = await Purchase.aggregate([
    { $match: { tenantId, deletedAt: null } },
    { $group: { _id: '$vendorId', n: { $sum: 1 } } },
    { $sort: { n: -1, _id: 1 } },
    { $limit: 1 },
  ]);
  const vendor = top ? await Vendor.findOne({ tenantId, _id: top._id }) : await Vendor.findOne({ tenantId }).sort({ createdAt: 1 });
  if (!vendor) return;
  const tp = await TradePartner.findOne({ tenantId, vendorId: vendor._id })
    || await TradePartner.create({ tenantId, kind: 'vendor', name: vendor.name, vendorId: vendor._id, createdBy: users.admin._id });
  await User.create({
    tenantId, name: `Accounts at ${vendor.name}`.slice(0, 100), email, phone: vendor.phone || undefined,
    roleId, tradePartnerId: tp._id, passwordHash, emailVerified: true, status: 'active',
  });
}

/** A portal step, run as that login's own request would be: under the partner guard. */
const asPartner = (ctx, fn) => tenantStore.run({ tenantId: ctx.tenantId, branchId: null, createBranchId: null, branchLocked: false, partner: ctx.partner }, fn);
const serials = (prefix, from, n) => Array.from({ length: n }, (_, i) => `${prefix}-${String(from + i).padStart(4, '0')}`);

async function seedNetwork({ tenantId, users, ctxFor, passwordHash, roleId }) {
  if (await User.exists({ email: { $in: ['distributor@demo.local', 'dealer@demo.local'] } }).setOptions({ crossTenant: true, withPartners: true })) return;
  const products = await Product.find({ tenantId, sku: { $in: ['CAM-B2', 'DVR-4', 'SMPS-10'] }, active: true }).select('sku name price stock trackStock');
  const by = new Map(products.map((p) => [p.sku, p]));
  const [cam, dvr, psu] = ['CAM-B2', 'DVR-4', 'SMPS-10'].map((k) => by.get(k));
  const enough = (p, n) => p && (!p.trackStock || p.stock >= n);
  if (!enough(cam, 8) || !enough(dvr, 5) || !enough(psu, 10)) return;

  const adminCtx = await ctxFor(users.admin);
  // Two business customers with no credit limit and nothing overdue, so the company's credit rules let the demo invoices through.
  const taken = await TradePartner.distinct('customerId', { tenantId, customerId: { $ne: null } });
  const limited = await BillingProfile.distinct('customerId', { tenantId, creditLimit: { $gt: 0 } });
  const candidates = await Customer.find({ tenantId, deletedAt: null, company: { $nin: [null, ''] }, _id: { $nin: [...taken, ...limited] } }).sort({ createdAt: 1 }).limit(30).select('name phone');
  const pick = [];
  for (const c of candidates) {
    if (pick.length === 2) break;
    if (!(await overdueInvoices(adminCtx, c._id)).length) pick.push(c);
  }
  if (pick.length < 2) return;

  const [dist, dealer] = await TradePartner.create([
    { tenantId, kind: 'distributor', name: pick[0].name, customerId: pick[0]._id, createdBy: users.admin._id },
    { tenantId, kind: 'dealer', name: pick[1].name, customerId: pick[1]._id, createdBy: users.admin._id },
  ]);
  const distUser = await User.create({ tenantId, name: `Accounts at ${dist.name}`.slice(0, 100), email: 'distributor@demo.local', phone: pick[0].phone || undefined, roleId, tradePartnerId: dist._id, passwordHash, emailVerified: true, status: 'active' });
  const dealerUser = await User.create({ tenantId, name: `Counter at ${dealer.name}`.slice(0, 100), email: 'dealer@demo.local', phone: pick[1].phone || undefined, roleId, tradePartnerId: dealer._id, passwordHash, emailVerified: true, status: 'active' });
  await TradeLink.create({ tenantId, distributorId: dist._id, dealerId: dealer._id, creditDays: 30, creditLimit: 500000_00, blockOverdue: true, createdBy: users.admin._id });
  // The Super Admin's warranty rule: 2 years, from the sale or 4 months after the dealer receives it (Option A).
  await savePolicy(adminCtx, { scope: 'default', months: 24, graceMonths: 4, startRule: 'sale_or_grace', replacement: 'remaining' });

  // The Partner Rewards programme, before the sales, so that they earn points (and the sale form has a coupon and gifts to give).
  await seedRewards(adminCtx);

  const D = await ctxFor(distUser);
  const R = await ctxFor(dealerUser);
  const camS = serials('DMCB2', 1, 8);
  const dvrS = serials('DMDV4', 1, 5);

  // 1. The company invoices opening stock to the distributor, dispatches it, and the distributor receives it (scanning the serials).
  const t1 = await sendFromCompany(adminCtx, {
    buyerId: String(dist._id), note: 'Opening stock',
    lines: [{ productId: String(cam._id), qty: 8, serials: camS }, { productId: String(dvr._id), qty: 3, serials: dvrS.slice(0, 3) }, { productId: String(psu._id), qty: 10, batch: 'B-2612' }],
  });
  await dispatchTransfer(adminCtx, t1.id, { courier: 'Own vehicle', challanNo: 'DC-0001', note: 'Two cartons' });
  await asPartner(D, () => receiveTransfer(D, t1.id, { serials: [...camS, ...dvrS.slice(0, 3)] }));

  // 2. The distributor sells part of it to its dealer, on the link's 30 days, and the dealer receives it.
  const t2 = await asPartner(D, () => sellToDealer(D, {
    buyerId: String(dealer._id), note: 'First order',
    lines: [{ productId: String(cam._id), qty: 4, rate: 2800_00, serials: camS.slice(0, 4) }, { productId: String(dvr._id), qty: 1, rate: 4500_00, serials: [dvrS[0]] }, { productId: String(psu._id), qty: 4, rate: 1000_00, batch: 'B-2612' }],
  }));
  await asPartner(D, () => dispatchTransfer(D, t2.id, { courier: 'City courier', docket: 'CC-50211' }));
  await asPartner(R, () => receiveTransfer(R, t2.id, {}));

  // 3. The dealer bills an end customer: two cameras with their power supplies; their warranty starts.
  await asPartner(R, () => createRetailSale(R, {
    customer: { name: 'Retail Customer A', phone: '9800000001', address: 'Shop pick-up' }, mode: 'UPI',
    lines: [{ productId: String(cam._id), qty: 2, rate: 3400_00, serials: camS.slice(0, 2) }, { productId: String(psu._id), qty: 2, rate: 1300_00 }],
  }));

  // 4. Money: the dealer paid part of its bill; the distributor records it.
  await asPartner(D, () => recordTradePayment(D, { buyerId: String(dealer._id), amount: 10000_00, mode: 'UPI', reference: 'UPI 4111 0000 0001' }));

  // 5. A warranty claim on a sold camera: raised by the dealer, passed on by the distributor to the company.
  const claim = await asPartner(R, () => raiseClaim(R, { serial: camS[0], problem: 'No picture at night: the infrared lights do not switch on.' }));
  await asPartner(D, () => forwardClaim(D, claim.id, { note: 'Checked: the IR board is faulty' }));

  // 6. Open orders: the dealer asks the distributor for recorders, the distributor asks the company for cameras.
  await asPartner(R, () => createOrder(R, { sellerId: String(dist._id), lines: [{ productId: String(dvr._id), qty: 2 }], note: 'For a new site next week' }));
  await asPartner(D, () => createOrder(D, { lines: [{ productId: String(cam._id), qty: 6 }] }));

  // 7. The dealer also buys from the company directly: dispatched, still on its way (the distributor never sees it).
  const t3 = await sendFromCompany(adminCtx, { buyerId: String(dealer._id), lines: [{ productId: String(dvr._id), qty: 2, serials: dvrS.slice(3, 5) }] });
  await dispatchTransfer(adminCtx, t3.id, { courier: 'City courier', docket: 'CC-50240', expectedAt: new Date(Date.now() + 2 * 864e5) });

  // 8. The dealer's low-stock level for cameras (2 left, low at 3): the "Low stock at a partner" rule finds it.
  await asPartner(R, () => setLowAt(R, String(cam._id), { lowAt: 3 }));
}
