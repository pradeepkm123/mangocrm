import { Branch } from '../branches/index.js';
import { addDays } from '../hr/calendar.js';
import { today } from './common.js';
import { Asset, AssetAssignment } from './assets-models.js';
import * as Reg from './assets.js';
import * as Assign from './assets-assign.js';
import * as Repair from './assets-repair.js';

const rs = (n) => n * 100; // the services take integer paise

/**
 * Demo company only: about twenty assets in every state the asset pages show (flagged `sample: true`; a real company
 * starts with none), made through the same services the routes use, so the history and the audit trail are real:
 * laptops held by three people (one handover acknowledged, one not), a laptop in repair with a temporary replacement
 * and a warranty ending within the month, an old laptop repaired three times, a phone that went missing, a tool
 * overdue for return, an accessory whose return waits for approval, an office key returned and approved, a testing
 * instrument in quarantine and a retired vehicle. Skipped once the company has any asset.
 */
export async function seedAssets({ users, ctxFor }) {
  const person = (mail) => users.team?.find((u) => u.email === mail);
  const hr = person('hr@demo.local');
  if (!hr) return;
  const [hrCtx, adminCtx] = await Promise.all([ctxFor(hr), ctxFor(users.admin)]);
  if (await Asset.exists({ tenantId: hrCtx.tenantId })) return;
  const t = today();
  const branches = await Branch.find({ tenantId: hrCtx.tenantId }).sort({ createdAt: 1 }).select('_id').limit(2).lean();
  const here = branches[0] ? String(branches[0]._id) : undefined;
  const reg = (input) => Reg.register(hrCtx, { condition: 'good', branchId: here, ...input }, { sample: true });
  const who = (mail) => person(mail)?._id && String(person(mail)._id);

  // ---------- Laptops ----------
  const dell = await reg({
    category: 'laptop', brand: 'Dell', model: 'Latitude 5440', serial: 'DL5440-7K2M91', purchaseDate: addDays(t, -420), purchaseValue: rs(68500),
    warrantyExpiry: addDays(t, 310), location: 'Head Office', condition: 'new',
  });
  const probook = await reg({
    category: 'laptop', brand: 'HP', model: 'ProBook 440 G10', serial: 'HP440G10-3Q8T55', purchaseDate: addDays(t, -250), purchaseValue: rs(59900),
    warrantyExpiry: addDays(t, 480), location: 'Head Office',
  });
  const thinkpad = await reg({
    category: 'laptop', brand: 'Lenovo', model: 'ThinkPad E14', serial: 'LNV-E14-0772XA', purchaseDate: addDays(t, -1650), purchaseValue: rs(36000),
    warrantyExpiry: addDays(t, -900), location: 'Store room', condition: 'poor', notes: 'Battery and keyboard replaced more than once.',
  });
  const elitebook = await reg({
    category: 'laptop', brand: 'HP', model: 'EliteBook 840', serial: 'HPE840-9D4R20', purchaseDate: addDays(t, -540), purchaseValue: rs(84000),
    warrantyExpiry: addDays(t, 190), location: 'Head Office',
  });
  const spare = await reg({
    category: 'laptop', brand: 'Acer', model: 'Aspire 5 (spare)', serial: 'ACR-A515-66L0Z7', purchaseDate: addDays(t, -705), purchaseValue: rs(47500),
    warrantyExpiry: addDays(t, 25), location: 'Head Office',
  });
  await reg({
    category: 'desktop', brand: 'Dell', model: 'OptiPlex 3000', serial: 'DOP3000-5H6N44', purchaseDate: addDays(t, -900), purchaseValue: rs(41000), location: 'Reception',
  });

  // ---------- Phones, cards, accessories, tools ----------
  const galaxy = await reg({
    category: 'mobile', brand: 'Samsung', model: 'Galaxy A34', serial: 'SM-A346-RZ8T0K', purchaseDate: addDays(t, -300), purchaseValue: rs(24999), warrantyExpiry: addDays(t, 65),
  });
  const redmi = await reg({
    category: 'mobile', brand: 'Redmi', model: 'Note 12', serial: 'RN12-4M7P93', purchaseDate: addDays(t, -380), purchaseValue: rs(14999),
  });
  await reg({ category: 'sim_card', name: 'Company SIM', serial: 'SIM-8991-0042-7716', purchaseDate: addDays(t, -200) });
  const idCard = await reg({ category: 'id_card', name: 'Employee ID card (blank)', purchaseDate: addDays(t, -60), purchaseValue: rs(80) });
  await reg({ category: 'access_card', name: 'Office access card', serial: 'ACC-0415' });
  const mouse = await reg({
    category: 'accessory', brand: 'Logitech', model: 'M221 wireless mouse', serial: 'LGM221-77A901', purchaseDate: addDays(t, -150), purchaseValue: rs(899),
  });
  const crimp = await reg({ category: 'tool', name: 'Network tool kit', brand: 'Generic', purchaseDate: addDays(t, -500), purchaseValue: rs(3200) });
  const meter = await reg({ category: 'testing_equipment', name: 'Digital multimeter', brand: 'Fluke', model: '117', serial: 'FLK117-2210-88', purchaseDate: addDays(t, -800), purchaseValue: rs(15500), warrantyExpiry: addDays(t, -60) });
  const bike = await reg({
    category: 'vehicle', name: 'Service motorcycle', brand: 'Hero', model: 'Splendor', serial: 'MBLHA10EJ-DEMO-1', purchaseDate: addDays(t, -2900), purchaseValue: rs(62000), condition: 'poor',
  });
  await reg({ category: 'furniture', name: 'Ergonomic office chair', purchaseDate: addDays(t, -400), purchaseValue: rs(7800) });
  await reg({ category: 'software_licence', name: 'Design software licence (1 seat)', purchaseDate: addDays(t, -120), purchaseValue: rs(14000), warrantyExpiry: addDays(t, 245) });
  const key = await reg({ category: 'office_key', name: 'Main door key', location: 'Head Office' });

  // ---------- Handovers ----------
  const tech = who('tech@demo.local');
  const sales = who('sales@demo.local');
  const staff = who('staff@demo.local');
  const support = who('support@demo.local');
  const manager = who('manager@demo.local');
  if (!tech || !sales || !staff || !support) return;

  const dellLoan = await Assign.assign(hrCtx, dell.id, { userId: tech, accessories: ['Charger', 'Laptop bag'], note: 'For site quotations' });
  await Assign.acknowledge(hrCtx, dellLoan.id, { stage: 'handover', note: 'Signed on paper at the handover; the scan will be uploaded' });
  await Assign.assign(hrCtx, probook.id, { userId: sales, accessories: ['Charger'], expectedReturn: addDays(t, 120) });
  await Assign.assign(hrCtx, galaxy.id, { userId: sales, accessories: ['Charger', 'USB cable'] });
  await Assign.assign(hrCtx, idCard.id, { userId: manager || support });

  // A tool that should have been back already: the expected date is moved into the past, as it would have passed with time.
  const toolLoan = await Assign.assign(hrCtx, crimp.id, { userId: tech, expectedReturn: addDays(t, 2), accessories: ['Carry case'] });
  await AssetAssignment.updateOne({ tenantId: hrCtx.tenantId, _id: toolLoan.id }, { $set: { expectedReturn: addDays(t, -4) } });

  // A phone that went missing: its last holder stays on record.
  await Assign.assign(hrCtx, redmi.id, { userId: staff, accessories: ['Charger'] });
  await Reg.setStatus(hrCtx, redmi.id, { to: 'missing', note: 'The employee reported it lost on a site visit' });

  // A laptop in repair, with a spare laptop given as a temporary replacement.
  await Assign.assign(hrCtx, elitebook.id, { userId: support, accessories: ['Charger'] });
  const fix = await Repair.raise(hrCtx, elitebook.id, { issue: 'The screen is cracked after a fall and the hinge is loose', warrantyService: true });
  await Repair.start(hrCtx, fix.id, { provider: 'Authorised service centre', expectedBack: addDays(t, 6) });
  await Assign.issueReplacement(hrCtx, fix.id, { assetId: spare.id, expectedReturn: addDays(t, 10) });

  // An old laptop repaired three times: the replacement plan shows why it should go.
  for (const [issue, cost] of [['Battery no longer holds charge', 4200], ['Keyboard keys not working', 3800], ['Motherboard fault after a power surge', 12000]]) {
    const r = await Repair.raise(hrCtx, thinkpad.id, { issue });
    await Repair.start(hrCtx, r.id, { provider: 'Local repair shop' });
    await Repair.complete(hrCtx, r.id, { conditionAfter: 'poor', cost: rs(cost) });
  }

  // A return recorded and waiting for a second person; and a key returned and approved.
  const mouseLoan = await Assign.assign(hrCtx, mouse.id, { userId: staff, accessories: ['USB receiver'] });
  await Assign.recordReturn(hrCtx, mouseLoan.id, { conditionIn: 'good', accessoriesReturned: ['USB receiver'], serialSeen: 'LGM221-77A901', outcome: 'available' });
  const keyLoan = await Assign.assign(hrCtx, key.id, { userId: support });
  await Assign.recordReturn(hrCtx, keyLoan.id, { conditionIn: 'good', outcome: 'available' });
  await Assign.approveReturn(adminCtx, keyLoan.id, { note: 'Checked at the front desk' });

  // Quarantined and retired.
  await Reg.setStatus(hrCtx, meter.id, { to: 'quarantine', note: 'Reads wrongly: kept apart until it is calibrated' });
  await Reg.setStatus(hrCtx, bike.id, { to: 'retired', note: 'Sold as scrap after the engine failed' });
}
