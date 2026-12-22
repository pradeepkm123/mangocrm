import mongoose from 'mongoose';

/**
 * A sample inventory database in the inventory software's own shape (its collection and field
 * names), for the demo company: three made-up brands, four warehouses (two with an account), product
 * stock, dispatches with scanned barcodes, the accounts' store receipts and sales, inward entries,
 * serial-number records and a few service and RMA records. Every name is invented; dates are
 * relative to `now`, so warranties are current whenever the demo is built.
 */

const DAY = 86_400_000;
const ObjectId = mongoose.mongo.ObjectId;

/** Small seeded random numbers, so the sample is the same every time. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

// model, brand, category, sub-category, description, warranty (years; null = none), available stock, MRP, dealer price (rupees)
const PRODUCTS = [
  ['CV-IP4-DF', 'Clearview', 'IP CAMERA', 'IP (Color)', '4 MP full-colour dome camera', 2, 320, 9500, 2100],
  ['CV-IP4-BF', 'Clearview', 'IP CAMERA', 'IP (Color)', '4 MP full-colour bullet camera', 2, 410, 9800, 2200],
  ['CV-IP2-D', 'Clearview', 'IP CAMERA', 'IP (Non-color)', '2 MP IR dome camera', 2, 6, 4500, 1600],
  ['NS-IP5-B', 'Northstar', 'IP CAMERA', 'IP (Color)', '5 MP colour bullet camera with audio', 3, 0, 12500, 3400],
  ['CV-HD2-DF', 'Clearview', 'HD CAMERA', 'HD (Color)', '2 MP full-colour HD dome camera', 2, 240, 3200, 1050],
  ['CV-HD2-BF', 'Clearview', 'HD CAMERA', 'HD (Color)', '2 MP full-colour HD bullet camera', 2, 185, 3400, 1100],
  ['VG-HD2-D', 'Vistaguard', 'HD CAMERA', 'HD (Non-color)', '2 MP IR HD dome camera', 1, 9, 2500, 950],
  ['VG-HD5-B', 'Vistaguard', 'HD CAMERA', 'HD (Non-color)', '5 MP IR HD bullet camera', 1, 0, 3900, 1450],
  ['CV-N08', 'Clearview', 'NVR', 'NVR', '8-channel network video recorder', 2, 64, 14500, 5200],
  ['CV-N16', 'Clearview', 'NVR', 'NVR', '16-channel network video recorder', 2, 38, 22500, 8900],
  ['NS-N32', 'Northstar', 'NVR', 'NVR', '32-channel NVR with 4 drive bays', 3, 4, 52000, 21500],
  ['CV-D04', 'Clearview', 'DVR', 'DVR', '4-channel DVR', 2, 120, 6500, 2300],
  ['CV-D08', 'Clearview', 'DVR', 'DVR', '8-channel DVR', 2, 95, 9200, 3300],
  ['VG-D16', 'Vistaguard', 'DVR', 'DVR', '16-channel DVR', 1, 0, 16500, 6400],
  ['CV-X08', 'Clearview', 'XVR', 'XVR', '8-channel hybrid recorder', 2, 70, 11000, 3900],
  ['NS-X16', 'Northstar', 'XVR', 'XVR', '16-channel hybrid recorder', 3, 7, 19500, 7600],
  ['NS-PTZ4', 'Northstar', 'PTZ', 'PTZ', '4 MP 25× zoom PTZ camera', 3, 3, 68000, 31000],
  ['CV-SW8P', 'Clearview', 'SWITCH', 'POE Switch', '8-port PoE switch', 1, 88, 5600, 2400],
  ['CV-SW16P', 'Clearview', 'SWITCH', 'POE Switch', '16-port PoE switch', 1, 5, 11800, 5100],
  ['VG-PS10', 'Vistaguard', 'POWER SUPPLY', 'SMPS', '12 V 10 A power supply', 1, 45, 1500, 520],
  ['VG-PS20', 'Vistaguard', 'POWER SUPPLY', 'SMPS', '12 V 20 A power supply', 1, 0, 2600, 940],
  ['CV-R4U', 'Clearview', 'RACK', '4U Rack', '4U wall-mount rack', null, 26, 4200, 1850],
];

const CUSTOMERS = [
  ['Anand Electronics', '14 Market Road', 'Coimbatore', '90000 10001'],
  ['Bright Homes Security', '22 Lake View Street', 'Bengaluru', '90000 10002'],
  ['City Mart Systems', '5 Station Road', 'Madurai', '90000 10003'],
  ['Delta Tech Solutions', '81 Ring Road', 'Hyderabad', '90000 10004'],
  ['Evergreen Apartments', '3 Garden Lane', 'Chennai', '90000 10005'],
  ['Fortune Traders', '9 Bazaar Street', 'Salem', '90000 10006'],
  ['Galaxy Infotech', '120 IT Park Road', 'Kochi', '90000 10007'],
  ['Harbour View Hotels', '2 Beach Road', 'Visakhapatnam', '90000 10008'],
  ['Indus Security Services', '47 Main Road', 'Pune', '90000 10009'],
  ['Jasmine Enterprises', '18 Temple Street', 'Tiruchirappalli', '90000 10010'],
];
const BUYERS = ['Green Park Villas', 'Sunrise School', 'Royal Bakery', 'Silver Oak Clinic', 'Maple Textiles', 'Orchid Residency', 'Pearl Jewellers', 'Riverside Warehouse'];
const SALES = ['Vijay', 'Priya', 'Sanjay', 'Meera'];

export function sampleInventory(now = new Date()) {
  const R = rng(20261222);
  const pick = (list) => list[Math.floor(R() * list.length)];
  const int = (a, b) => a + Math.floor(R() * (b - a + 1));
  // `daysAgo` days back, at about `hour` o'clock in India; never later than now.
  const at = (daysAgo, hour = 11) => new Date(Math.min(now.getTime() - 60_000, now.getTime() - daysAgo * DAY - (now.getUTCHours() - hour + 5) * 3_600_000));
  const code = (model, d, n) => `${model}${d.toISOString().slice(2, 10).replace(/-/g, '')}${String(n).padStart(4, '0')}`;

  const products = PRODUCTS.map(([model, brand, category, subCategory, productDescriptions, warranty, stock, mrp, dealerPrice], i) => ({
    _id: new ObjectId(),
    brand, model, productDescriptions, mrp, dealerPrice, uom: 'NOS', warranty, category, subCategory,
    reorderLevel: stock, stockQuantity: stock,
    stockStatus: stock === 0 ? 'Out of Stock' : stock < 10 ? 'Low Stock' : 'In Stock',
    productImage: null, isSpare: false, isAccessory: false, isDisposed: false,
    createdAt: at(400 - i * 6), updatedAt: at(int(1, 30)),
  }));
  const byModel = Object.fromEntries(products.map((p) => [p.model, p]));
  const categories = [...new Set(PRODUCTS.map((p) => p[2]))].map((name, i) => ({ name, status: true, createdOn: at(420 - i) }));
  const subcategories = [...new Set(PRODUCTS.map((p) => p[3]))].map((name, i) => ({ name, status: true, createdOn: at(419 - i) }));
  const brands = ['Clearview', 'Northstar', 'Vistaguard'].map((brand, i) => ({ brand, status: true, createdOn: at(421 - i) }));

  const north = new ObjectId();
  const south = new ObjectId();
  const warehouses = [
    { warehouse: 'CENTRAL WAREHOUSE', contactPerson: 'Arun Prakash', city: 'Chennai', state: 'Tamil Nadu', country: 'India', status: true, createdOn: at(420) },
    { warehouse: 'NORTH DEPOT', contactPerson: 'Kiran Rao', city: 'Delhi', state: 'Delhi', country: 'India', status: true, createdOn: at(300) },
    { warehouse: 'SOUTH DEPOT', contactPerson: 'Divya Menon', city: 'Madurai', state: 'Tamil Nadu', country: 'India', status: true, createdOn: at(280) },
    { warehouse: 'EAST HUB', contactPerson: '', city: 'Kolkata', state: 'West Bengal', country: 'India', status: true, createdOn: at(90) },
  ];
  // Accounts only: no e-mail addresses or passwords in the sample.
  const users = [
    { _id: north, name: 'Kiran Rao', role: 'Warehouse', warehouseName: 'NORTH DEPOT', assignedLocation: 'Delhi' },
    { _id: south, name: 'Divya Menon', role: 'Warehouse', warehouseName: 'SOUTH DEPOT', assignedLocation: 'Madurai' },
    { _id: new ObjectId(), name: 'Inventory Admin', role: 'Super Admin' },
  ];
  const DEPOTS = [
    { name: 'North Depot', store: 'NORTH DEPOT STORE', userId: north, city: 'Delhi' },
    { name: 'South Depot', store: 'SOUTH DEPOT STORE', userId: south, city: 'Madurai' },
  ];

  const movable = products.filter((p) => p.reorderLevel > 0 && p.category !== 'RACK');
  const dispatches = [];
  const storeinwards = [];
  const stockoutwards = [];
  let serial = 1;
  for (let i = 0; i < 64; i++) {
    const p = movable[i % movable.length];
    const daysAgo = 126 - i * 2;
    const date = at(daysAgo, 10 + (i % 7));
    const depot = i % 4 === 1 ? DEPOTS[0] : i % 5 === 2 ? DEPOTS[1] : null;
    const c = depot ? null : CUSTOMERS[i % CUSTOMERS.length];
    const quantity = depot ? int(12, 40) : int(2, 24);
    const barcodes = Array.from({ length: quantity }, () => code(p.model, date, serial++));
    dispatches.push({
      _id: new ObjectId(),
      invoiceNumber: `INV${1001 + i}`,
      modelNo: p.model, quantity, price: p.dealerPrice, salePerson: SALES[i % SALES.length], barcodes,
      dispatchDate: date,
      customerName: depot ? depot.name : c[0],
      customerAddress: depot ? `${depot.name}, ${depot.city}` : `${c[1]}, ${c[2]}`,
      mailId: '', phoneNumber: depot ? '' : c[3], gstNo: '', customerType: '',
      storeName: depot ? depot.store : c[2].toUpperCase(),
      category: p.category, subCategory: p.subCategory, status: 'Dispatched',
      createdAt: date, updatedAt: date,
    });
    if (!depot) continue;
    // The account takes the dispatch into its store two days later and sells some of it on.
    const got = at(daysAgo - 2, 12);
    storeinwards.push({
      _id: new ObjectId(), invoiceNumber: `INV${1001 + i}`, modelNo: p.model, model: p.model, quantity, scannedBarcode: barcodes,
      userId: String(depot.userId), storeName: depot.store, brand: p.brand, dealerPrice: p.dealerPrice, mrp: p.mrp,
      subCategory: p.subCategory, category: p.category, currentStock: quantity, pricePerUnit: p.dealerPrice, salePerson: '', owner: depot.store, isAccessory: false, createdAt: got,
    });
    if (daysAgo < 8) continue;
    const n = Math.max(1, Math.floor(quantity / 3));
    const soldOn = at(daysAgo - 6, 15);
    stockoutwards.push({
      _id: new ObjectId(), modelNo: p.model, quantity: n, reason: 'Sale', reference: `S-${2001 + stockoutwards.length}`,
      userId: String(depot.userId), storeName: depot.store, category: p.category, subCategory: p.subCategory,
      customerName: pick(BUYERS), customerMobile: `90000 2${String(stockoutwards.length).padStart(4, '0')}`, customerAddress: depot.city,
      scannedCodes: barcodes.slice(0, n).join(', '), scannedList: barcodes.slice(0, n), price: Math.round(p.dealerPrice * 1.25),
      salePerson: depot.name, owner: depot.store, createdAt: soldOn, updatedAt: soldOn,
    });
  }

  // One unit dispatched long ago, so the warranty check also shows an expired warranty.
  const oldP = byModel['CV-D04'];
  const oldDate = at(30 * 31, 11);
  const oldCode = code(oldP.model, oldDate, serial++);
  dispatches.push({
    _id: new ObjectId(), invoiceNumber: 'INV0950', modelNo: oldP.model, quantity: 1, price: oldP.dealerPrice, salePerson: 'Vijay', barcodes: [oldCode],
    dispatchDate: oldDate, customerName: CUSTOMERS[4][0], customerAddress: `${CUSTOMERS[4][1]}, ${CUSTOMERS[4][2]}`, mailId: '', phoneNumber: CUSTOMERS[4][3], gstNo: '', customerType: '',
    storeName: CUSTOMERS[4][2].toUpperCase(), category: oldP.category, subCategory: oldP.subCategory, status: 'Dispatched', createdAt: oldDate, updatedAt: oldDate,
  });

  // Serial-number records: the first unit of the first dispatches, and units still on the shelf.
  const warranties = [];
  const unit = (p, sn, extra) => ({
    _id: new ObjectId(), serialNumber: sn, barcode: sn, productName: p.productDescriptions, modelNo: p.model, brand: p.brand, category: p.category, subCategory: p.subCategory,
    currentLocation: 'CENTRAL WAREHOUSE', inward: { invoiceNo: `PO-${4000 + warranties.length}`, location: 'CENTRAL WAREHOUSE' },
    supplierWarranty: { period: 24, periodUnit: 'MONTHS' }, customerWarranty: { period: (p.warranty || 1) * 12, periodUnit: 'MONTHS', startDate: null, endDate: null },
    warrantyPeriod: (p.warranty || 1) * 12, warrantyUnit: 'MONTHS', status: 'NOT_STARTED', notes: '', warrantyStartDate: null, warrantyEndDate: null,
    ...extra,
  });
  for (const d of dispatches.slice(0, 24)) {
    const p = byModel[d.modelNo];
    warranties.push(unit(p, d.barcodes[0], {
      currentStatus: 'DISPATCHED', stockStatus: 'DISPATCHED', currentLocation: d.storeName,
      dispatch: { date: d.dispatchDate, dispatchNo: d.invoiceNumber, destinationStore: d.storeName, salesPerson: d.salePerson },
      sale: { sold: false }, createdAt: new Date(d.dispatchDate.getTime() - 9 * DAY), updatedAt: d.dispatchDate,
    }));
  }
  for (let i = 0; i < 6; i++) {
    const p = movable[(i * 3) % movable.length];
    const got = at(20 - i, 10);
    warranties.push(unit(p, code(p.model, got, serial++), { currentStatus: 'IN_STOCK', stockStatus: 'IN_STOCK', sale: { sold: false }, createdAt: got, updatedAt: got }));
  }
  // A unit sold to a customer, found faulty and replaced.
  const rp = byModel['CV-IP4-DF'];
  const soldDate = at(70, 12);
  const replacedSn = code(rp.model, soldDate, serial++);
  const newSn = code(rp.model, at(40), serial++);
  warranties.push(unit(rp, replacedSn, {
    currentStatus: 'REPLACED', stockStatus: 'REPLACED', status: 'REPLACED',
    sale: { sold: true, date: soldDate, invoiceNo: 'S-1990', customerName: 'Orchid Residency', customerMobile: '90000 30001', customerAddress: 'Chennai', salePerson: 'Priya' },
    customerWarranty: { period: 24, periodUnit: 'MONTHS', startDate: soldDate, endDate: new Date(soldDate.getTime() + 730 * DAY) },
    replacement: { isReplacement: false, isOriginalReplaced: true, rmaNumber: 'RMA-3001', replacedBySerialNumber: newSn },
    createdAt: at(90), updatedAt: at(40),
  }));

  // Inward entries at the central warehouse (the Reports page's inward list).
  const inventories = Array.from({ length: 26 }, (_, i) => {
    const p = products[(i * 5) % products.length];
    const quantity = int(10, 120);
    const date = at(150 - i * 5, 9 + (i % 6));
    return {
      _id: new ObjectId(), modelNo: p.model, model: p.model, quantity, currentStock: quantity, scannedCodes: '', barcodes: [],
      location: 'Chennai', brand: p.brand, dealerPrice: p.dealerPrice, mrp: p.mrp, subCategory: p.subCategory, category: p.category,
      isSpare: false, isAccessory: false, active: true, stockStatus: 'In Stock', createdAt: date, updatedAt: date,
    };
  });

  // Service desk records on dispatched units.
  const svc = (d, n, status, problem, daysAgo) => ({
    _id: new ObjectId(), serviceId: `SRV-${1001 + n}`, serialNo: d.barcodes[1] || d.barcodes[0], modelNo: d.modelNo, warrantyStatus: 'IN_WARRANTY',
    receivedDate: at(daysAgo), customerName: d.customerName, customerPhone: d.phoneNumber, customerAddress: d.customerAddress,
    problemDescription: problem, productImage: null, status, storeName: d.storeName, createdBy: 'Service desk', dispatchStatus: '', paymentAmount: '0', quantity: 1,
    createdAt: at(daysAgo), updatedAt: at(Math.max(0, daysAgo - 3)),
  });
  const services = [
    svc(dispatches[3], 0, 'COMPLETED', 'No picture at night; IR board changed', 60),
    svc(dispatches[10], 1, 'PENDING', 'Recorder restarts every few hours', 6),
    svc(dispatches[17], 2, 'COMPLETED', 'Power adapter replaced', 25),
  ];
  const sr = dispatches[12];
  const servicerequests = [{
    _id: new ObjectId(), ticketNo: 'TKT-2001', storeName: sr.storeName, modelNo: sr.modelNo, category: sr.category, subCategory: sr.subCategory,
    serialNumber: sr.barcodes[0], purchaseDate: sr.dispatchDate, invoiceNo: sr.invoiceNumber, dealerName: sr.customerName,
    warranty: { status: 'IN_WARRANTY', expiryDate: null, warrantyPeriodMonths: 24 }, complaint: { category: 'Video', description: 'Camera image flickers in daylight' },
    currentStatus: 'IN_REPAIR', createdBy: 'Service desk', createdAt: at(9), updatedAt: at(4),
  }];
  const rmas = [{
    _id: new ObjectId(), rmaNo: 'RMA-3001', ticketNo: 'TKT-1990', storeName: 'CHENNAI', modelNo: rp.model, category: rp.category, serialNumber: replacedSn,
    warrantyStatus: 'IN_WARRANTY', currentStatus: 'REPLACED', priority: 'NORMAL', diagnosis: { observedFault: 'IR LEDs not working', repairPossible: false },
    receivedAt: at(45), createdAt: at(45), updatedAt: at(40),
  }];

  return { products, categories, subcategories, brands, warehouses, users, dispatches, storeinwards, stockoutwards, inventories, warranties, services, servicerequests, rmas };
}
