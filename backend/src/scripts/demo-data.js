/**
 * Static demo data: branches, the extra team, products, prospects and customers. All names,
 * companies, phone numbers and GSTINs are made up for the demo organization.
 */
import { gstinCheckChar } from '../modules/serviceops/gstin.js';

/** Three offices. `office` is where field days start; `places` are areas visited around it. */
export const BRANCHES = [
  {
    code: 'CHN', name: 'Chennai HQ', phone: '044 2855 0100', address: '12 Anna Salai, Chennai 600002', state: 'Tamil Nadu',
    office: { lat: 13.0604, lng: 80.2496, name: 'Office, Anna Salai' },
    places: {
      'T. Nagar': [13.0418, 80.2341], Guindy: [13.0067, 80.2206], Adyar: [13.0012, 80.2565], Velachery: [12.9815, 80.218],
      Mylapore: [13.0368, 80.2676], Nungambakkam: [13.0569, 80.2425], 'Anna Nagar': [13.085, 80.2101], Egmore: [13.0732, 80.2609],
      Kilpauk: [13.0827, 80.242], Porur: [13.0382, 80.1565], Ambattur: [13.1143, 80.1548], Chromepet: [12.9516, 80.1462],
      Sholinganallur: [12.901, 80.2279], Tambaram: [12.9249, 80.1], Santhome: [13.0331, 80.2777], Royapettah: [13.0544, 80.2638],
      Thiruvanmiyur: [12.983, 80.2594], Kodambakkam: [13.0521, 80.2255], Saidapet: [13.0213, 80.2231], Vadapalani: [13.05, 80.2121],
      Perungudi: [12.9654, 80.2461], Washermanpet: [13.1148, 80.2872], 'Ashok Nagar': [13.0372, 80.2121], 'Besant Nagar': [13.0002, 80.2668],
      Sowcarpet: [13.0925, 80.2817], Pallavaram: [12.9675, 80.1491], Medavakkam: [12.9171, 80.1923], Taramani: [12.9863, 80.2432],
      Ennore: [13.2146, 80.3203], 'KK Nagar': [13.0405, 80.1999],
    },
  },
  {
    code: 'CBE', name: 'Coimbatore', phone: '0422 435 0200', address: '48 Avinashi Road, Peelamedu, Coimbatore 641004', state: 'Tamil Nadu',
    office: { lat: 11.0246, lng: 77.0027, name: 'Office, Avinashi Road' },
    places: {
      'RS Puram': [11.0066, 76.9504], Gandhipuram: [11.0168, 76.9675], Peelamedu: [11.0247, 77.0024], 'Saibaba Colony': [11.0247, 76.9433],
      Singanallur: [10.9989, 77.0276], 'Race Course': [11.0006, 76.975], Ukkadam: [10.9887, 76.9616], Saravanampatti: [11.079, 76.999],
      Ganapathy: [11.0412, 76.9772], Vadavalli: [11.0225, 76.9036], Kuniyamuthur: [10.9655, 76.9536], Kurichi: [10.9587, 76.9626],
      Ramanathapuram: [11.0027, 76.9879], 'Town Hall': [10.9946, 76.9619],
    },
  },
  {
    code: 'MDU', name: 'Madurai', phone: '0452 439 0300', address: '7 Bypass Road, Madurai 625010', state: 'Tamil Nadu',
    office: { lat: 9.9252, lng: 78.1198, name: 'Office, Bypass Road' },
    places: {
      'Anna Nagar': [9.9196, 78.1452], 'KK Nagar': [9.9327, 78.1426], Goripalayam: [9.9306, 78.1252], Tallakulam: [9.9391, 78.1307],
      'SS Colony': [9.9272, 78.105], Thiruparankundram: [9.8807, 78.0711], Mattuthavani: [9.945, 78.1579], Periyar: [9.9168, 78.1135],
      Simmakkal: [9.9264, 78.1213], 'Town Hall Road': [9.9178, 78.1188], Arasaradi: [9.9311, 78.1061],
    },
  },
];

/**
 * The 15 people added to the original nine logins (the last two: the HR and Finance logins,
 * hr@demo.local and finance@demo.local, who work across every branch).
 * [emailLocal, name, roleKey, title, phone, branchCode, managerKey]; managerKey is a users-map key
 * (admin, manager, leader, support) or an emailLocal of this list.
 */
export const STAFF = [
  ['karthik', 'Karthik Raja', 'sales_executive', 'Sales Executive', '9840000010', 'CHN', 'leader'],
  ['anand', 'Anand Kumar', 'technician', 'Senior Technician', '9840000011', 'CHN', 'support'],
  ['vignesh', 'Vignesh Ravi', 'technician', 'Helper', '9840000012', 'CHN', 'support'],
  ['nandhini', 'Nandhini Sekar', 'branch_admin', 'Customer Support Executive', '9840000013', 'CHN', 'admin'],
  ['suresh', 'Suresh Babu', 'branch_admin', 'Branch Manager, Coimbatore', '9840000014', 'CBE', 'admin'],
  ['divya', 'Divya Bharathi', 'sales_executive', 'Sales Executive', '9840000015', 'CBE', 'suresh'],
  ['prakash', 'Prakash Mani', 'sales_executive', 'Sales Executive', '9840000016', 'CBE', 'suresh'],
  ['senthil', 'Senthil Kumar', 'technician', 'Field Technician', '9840000017', 'CBE', 'suresh'],
  ['bala', 'Bala Murugan', 'technician', 'Helper', '9840000018', 'CBE', 'suresh'],
  ['meenakshi', 'Meenakshi Sundaram', 'branch_admin', 'Branch In-charge, Madurai', '9840000019', 'MDU', 'admin'],
  ['ganesh', 'Ganesh Pandian', 'sales_executive', 'Sales Executive', '9840000020', 'MDU', 'meenakshi'],
  ['karuppasamy', 'Karuppasamy P', 'technician', 'Field Technician', '9840000021', 'MDU', 'meenakshi'],
  ['selvi', 'Selvi Murugesan', 'staff', 'Office Assistant', '9840000022', 'MDU', 'meenakshi'],
  ['hr', 'Harini Gopal', 'hr', 'HR Manager', '9840000031', 'CHN', 'admin'],
  ['finance', 'Ashwin Natarajan', 'finance', 'Finance Manager', '9840000032', 'CHN', 'admin'],
];

/** Titles, managers and branches for the original nine (keys of the users map). */
export const ORIGINAL_STAFF = {
  admin: { title: 'Managing Director', branch: 'CHN' },
  manager: { title: 'Sales Manager', branch: 'CHN' },
  leader: { title: 'Team Leader, Sales', branch: 'CHN', manager: 'manager' },
  sales: { title: 'Sales Executive', branch: 'CHN', manager: 'leader' },
  sales2: { title: 'Sales Executive', branch: 'CHN', manager: 'leader' },
  tech: { title: 'Field Technician', branch: 'CHN', manager: 'support' },
  tech2: { title: 'Field Technician', branch: 'CHN', manager: 'support' },
  support: { title: 'Service Coordinator', branch: 'CHN', manager: 'admin' },
  staff: { title: 'Driver', branch: 'CHN', manager: 'support' },
};

/** The original six products (kept exactly, other seeds look them up by SKU) plus their purchase cost. */
export const BASE_PRODUCTS = [
  { name: 'CCTV Dome Camera 2MP', sku: 'CAM-D2', hsn: '852580', category: 'Cameras', price: 2450, gstRate: 18, cost: 1750, brand: 'Hikvision' },
  { name: 'NVR 8 Channel', sku: 'NVR-8', hsn: '852190', category: 'Recorders', price: 7800, gstRate: 18, cost: 5900, brand: 'Hikvision' },
  { name: 'Biometric Attendance Device', sku: 'BIO-1', hsn: '847150', category: 'Access control', price: 6200, gstRate: 18, cost: 4300, brand: 'eSSL' },
  { name: 'Video Door Phone', sku: 'VDP-7', hsn: '851762', category: 'Intercom', price: 9500, gstRate: 18, cost: 7100, brand: 'CP Plus' },
  { name: 'Installation charges', sku: 'SRV-INST', hsn: '998732', category: 'Services', price: 1500, gstRate: 18, unit: 'Job' },
  { name: 'Annual Maintenance Contract', sku: 'SRV-AMC', hsn: '998713', category: 'Services', price: 12000, gstRate: 18, unit: 'Year' },
];

/**
 * More products. Goods are stock-tracked: `left` is the stock that should remain after the demo
 * sales (opening stock is sized from the planned sales), so a few end low or out of stock.
 */
export const MORE_PRODUCTS = [
  { name: 'CCTV Bullet Camera 2MP', sku: 'CAM-B2', hsn: '852580', category: 'Cameras', price: 2650, cost: 1850, brand: 'CP Plus', lowStockAt: 6, left: 22 },
  { name: 'IP Dome Camera 4MP', sku: 'CAM-IP4', hsn: '852580', category: 'Cameras', price: 4900, cost: 3600, brand: 'Hikvision', lowStockAt: 5, left: 14 },
  { name: 'PTZ Camera 2MP 25x Zoom', sku: 'CAM-PTZ', hsn: '852580', category: 'Cameras', price: 28500, cost: 21500, brand: 'Dahua', lowStockAt: 2, left: 1 },
  { name: 'Wi-Fi Smart Camera 3MP', sku: 'CAM-WIFI', hsn: '852580', category: 'Cameras', price: 3200, cost: 2300, brand: 'Imou', lowStockAt: 5, left: 0 },
  { name: 'DVR 4 Channel', sku: 'DVR-4', hsn: '852190', category: 'Recorders', price: 4200, cost: 3000, brand: 'CP Plus', lowStockAt: 3, left: 9 },
  { name: 'NVR 16 Channel', sku: 'NVR-16', hsn: '852190', category: 'Recorders', price: 16500, cost: 12400, brand: 'Hikvision', lowStockAt: 2, left: 3 },
  { name: 'Surveillance HDD 1TB', sku: 'HDD-1T', hsn: '847170', category: 'Storage', price: 4100, cost: 3300, brand: 'Seagate', lowStockAt: 4, left: 3 },
  { name: 'Surveillance HDD 2TB', sku: 'HDD-2T', hsn: '847170', category: 'Storage', price: 6300, cost: 5100, brand: 'WD', lowStockAt: 3, left: 7 },
  { name: 'SMPS Power Supply 12V 10A', sku: 'SMPS-10', hsn: '850440', category: 'Power', price: 950, cost: 520, brand: 'Generic', lowStockAt: 10, left: 34 },
  { name: 'UPS 600VA', sku: 'UPS-600', hsn: '850440', category: 'Power', price: 3400, cost: 2600, brand: 'APC', lowStockAt: 3, left: 2 },
  { name: 'Battery 12V 7Ah', sku: 'BAT-7AH', hsn: '850720', category: 'Power', price: 1150, cost: 780, brand: 'Exide', lowStockAt: 6, left: 11 },
  { name: '3+1 Coaxial Cable 90m', sku: 'CBL-COAX', hsn: '854420', category: 'Cables & accessories', price: 2200, cost: 1500, brand: 'Finolex', unit: 'Roll', lowStockAt: 4, left: 12 },
  { name: 'BNC Connector (pack of 10)', sku: 'BNC-10', hsn: '853690', category: 'Cables & accessories', price: 350, cost: 150, brand: 'Generic', unit: 'Pack', lowStockAt: 10, left: 46 },
  { name: 'PoE Switch 8 Port', sku: 'POE-8', hsn: '851762', category: 'Networking', price: 5600, cost: 4200, brand: 'TP-Link', lowStockAt: 3, left: 5 },
  { name: 'RFID Access Control Kit', sku: 'ACC-RFID', hsn: '847190', category: 'Access control', price: 8900, cost: 6400, brand: 'eSSL', unit: 'Set', lowStockAt: 2, left: 3 },
  { name: 'Electromagnetic Lock 600 lb', sku: 'EM-600', hsn: '830140', category: 'Access control', price: 3600, cost: 2500, brand: 'eSSL', lowStockAt: 3, left: 6 },
  { name: 'Video Door Phone 4.3 inch', sku: 'VDP-4', hsn: '851762', category: 'Intercom', price: 6900, cost: 5100, brand: 'CP Plus', unit: 'Set', lowStockAt: 2, left: 2 },
  { name: 'Wireless Intruder Alarm Kit', sku: 'ALM-WL', hsn: '853110', category: 'Alarms', price: 7800, cost: 5600, brand: 'Honeywell', unit: 'Set', lowStockAt: 2, left: 4 },
  { name: 'Site survey charges', sku: 'SRV-SURV', hsn: '998739', category: 'Services', price: 750, unit: 'Visit' },
  { name: 'Biometric AMC (per device)', sku: 'SRV-AMC-BIO', hsn: '998713', category: 'Services', price: 3500, unit: 'Year' },
];

/** The original 14 enquiries: [title, firstName, lastName, company, city] and their branch. */
export const ORIGINAL_PEOPLE = [
  ['Mr.', 'Suresh', 'Kumar', 'Sri Lakshmi Textiles', 'Chennai'], ['Ms.', 'Anitha', 'Rao', 'Green Leaf Hospital', 'Coimbatore'],
  ['Dr.', 'Ravi', 'Shankar', 'Shankar Clinic', 'Madurai'], ['Mr.', 'Vikram', 'Singh', 'Singh Logistics', 'Bengaluru'],
  ['Mrs.', 'Meena', 'Krishnan', 'Krishna Sweets', 'Chennai'], ['Mr.', 'Arun', 'Prakash', 'Prakash Builders', 'Trichy'],
  ['Ms.', 'Fathima', 'Begum', 'Al Noor School', 'Vellore'], ['Mr.', 'Karthik', 'Subramanian', 'KS Engineering', 'Salem'],
  ['M/s.', 'Bharat', 'Electricals', 'Bharat Electricals', 'Hosur'], ['Mr.', 'Naveen', 'Reddy', 'Reddy Apartments', 'Hyderabad'],
  ['Ms.', 'Lakshmi', 'Narayanan', 'LN Jewellers', 'Chennai'], ['Mr.', 'George', 'Thomas', 'St. Thomas College', 'Kochi'],
  ['Mr.', 'Senthil', 'Nathan', 'SN Motors', 'Erode'], ['Ms.', 'Divya', 'Menon', 'Menon & Co', 'Chennai'],
];
/** Branch serving each city of the original records. */
export const CITY_BRANCH = {
  Chennai: 'CHN', Bengaluru: 'CHN', Vellore: 'CHN', Hosur: 'CHN', Hyderabad: 'CHN',
  Coimbatore: 'CBE', Salem: 'CBE', Erode: 'CBE', Kochi: 'CBE', Tiruppur: 'CBE', Pollachi: 'CBE', Mettupalayam: 'CBE', Ooty: 'CBE', Palakkad: 'CBE',
  Madurai: 'MDU', Trichy: 'MDU', Dindigul: 'MDU', Tirunelveli: 'MDU', Sivakasi: 'MDU', Karaikudi: 'MDU', Virudhunagar: 'MDU', Rameswaram: 'MDU', Theni: 'MDU',
};
export const STATE_OF = { Bengaluru: 'Karnataka', Hosur: 'Tamil Nadu', Hyderabad: 'Telangana', Kochi: 'Kerala', Palakkad: 'Kerala' };
export const stateOf = (city) => STATE_OF[city] || 'Tamil Nadu';
/** First pincode of each city (India Post); larger cities spread over their first twenty. */
const PIN_BASE = {
  Chennai: 600001, Coimbatore: 641001, Madurai: 625001, Bengaluru: 560001, Trichy: 620001, Hyderabad: 500001,
  Vellore: 632001, Salem: 636001, Hosur: 635109, Kochi: 682001, Erode: 638001, Tiruppur: 641601, Palakkad: 678001,
  Ooty: 643001, Virudhunagar: 626001, Rameswaram: 623526, Theni: 625531, Bhubaneswar: 751001, Kolkata: 700001,
};
const BIG = new Set(['Chennai', 'Coimbatore', 'Madurai', 'Bengaluru', 'Trichy', 'Hyderabad', 'Bhubaneswar', 'Kolkata']);
export const pincodeOf = (city, k = 0) => (PIN_BASE[city] ? String(PIN_BASE[city] + (BIG.has(city) ? k % 20 : 0)) : undefined);

/**
 * Attendance offices of the east branches (Bhubaneswar and Kolkata, see demo-branches.js), next to
 * the head office. The id is the branch code in lower case, so the demo's punches for a branch's
 * people are made at their own office.
 */
export const EAST_OFFICES = [
  { id: 'bbs', name: 'Bhubaneswar office, Saheed Nagar', lat: 20.2893, lng: 85.8446, radius: 200 },
  { id: 'kol', name: 'Kolkata office, Park Street', lat: 22.5534, lng: 88.3522, radius: 200 },
];

/** Contact names for the generated prospects. */
export const MALE = ['Senthil', 'Arun', 'Balaji', 'Dinesh', 'Hari', 'Jagan', 'Mani', 'Naveen', 'Prabhu', 'Rajesh', 'Saravanan', 'Vasanth', 'Yogesh', 'Ashok', 'Gopal', 'Karthikeyan', 'Murali', 'Sathish', 'Vijay', 'Anbu', 'Ilango', 'Madhan', 'Raghav', 'Siva', 'Thiru', 'Kumaran'];
export const FEMALE = ['Anitha', 'Bhavani', 'Chitra', 'Deepika', 'Gayathri', 'Hema', 'Indhu', 'Janani', 'Kalpana', 'Lavanya', 'Malathi', 'Nithya', 'Priyanka', 'Radha', 'Sangeetha', 'Uma', 'Vidhya', 'Yamini', 'Shalini', 'Kavitha'];
export const SURNAMES = ['Kumar', 'Raj', 'Krishnan', 'Subramanian', 'Natarajan', 'Sundaram', 'Rajendran', 'Pandian', 'Velu', 'Arumugam', 'Chandran', 'Ramasamy', 'Selvam', 'Iyer', 'Nair', 'Srinivasan', 'Ganesan', 'Mohan', 'Prakash', 'Durai', 'Shanmugam', 'Thangaraj'];

/**
 * New prospects (in the order they enquired): [company or null for a home owner, area, city, branch, industry].
 */
export const PROSPECTS = [
  ['Anna Nagar Dental Care', 'Anna Nagar', 'Chennai', 'CHN', 'Healthcare'],
  ['Kovai Sweets & Snacks', 'RS Puram', 'Coimbatore', 'CBE', 'Retail'],
  ['Marina Residency Owners Association', 'Santhome', 'Chennai', 'CHN', 'Residential'],
  ['Vaigai Silk House', 'Town Hall Road', 'Madurai', 'MDU', 'Retail'],
  ['Guindy Auto Components', 'Guindy', 'Chennai', 'CHN', 'Manufacturing'],
  ['Peelamedu Spinning Mills', 'Peelamedu', 'Coimbatore', 'CBE', 'Textiles'],
  ['Sri Vari Silks', 'T. Nagar', 'Chennai', 'CHN', 'Retail'],
  ['Madurai Mess & Meals', 'Simmakkal', 'Madurai', 'MDU', 'Hospitality'],
  ['Adyar Montessori School', 'Adyar', 'Chennai', 'CHN', 'Education'],
  ['Saravanampatti Tech Park – Block B', 'Saravanampatti', 'Coimbatore', 'CBE', 'IT services'],
  ['Porur Warehousing Co', 'Porur', 'Chennai', 'CHN', 'Logistics'],
  ['KK Nagar Scan Centre', 'KK Nagar', 'Madurai', 'MDU', 'Healthcare'],
  ['Ambattur Precision Tools', 'Ambattur', 'Chennai', 'CHN', 'Manufacturing'],
  ['Siruvani Ortho Clinic', 'Saibaba Colony', 'Coimbatore', 'CBE', 'Healthcare'],
  ['Mylapore Fine Jewellers', 'Mylapore', 'Chennai', 'CHN', 'Retail'],
  [null, 'Velachery', 'Chennai', 'CHN', 'Residential'],
  ['Kovai Pumps & Motors', 'Ganapathy', 'Coimbatore', 'CBE', 'Manufacturing'],
  ['Thiruparankundram Matriculation School', 'Thiruparankundram', 'Madurai', 'MDU', 'Education'],
  ['Kilpauk Diagnostics', 'Kilpauk', 'Chennai', 'CHN', 'Healthcare'],
  ['Gandhipuram Bakery', 'Gandhipuram', 'Coimbatore', 'CBE', 'Retail'],
  ['Chromepet Fresh Mart', 'Chromepet', 'Chennai', 'CHN', 'Retail'],
  ['Dindigul Lock Works', 'Dindigul', 'Dindigul', 'MDU', 'Manufacturing'],
  ['OMR Co-working Hub', 'Sholinganallur', 'Chennai', 'CHN', 'IT services'],
  ['Tiruppur Knitwear Exports', 'Tiruppur', 'Tiruppur', 'CBE', 'Textiles'],
  [null, 'Tambaram', 'Chennai', 'CHN', 'Residential'],
  ['Nellai Sweets & Halwa', 'Tirunelveli', 'Tirunelveli', 'MDU', 'Retail'],
  ['Egmore Heritage Hotel', 'Egmore', 'Chennai', 'CHN', 'Hospitality'],
  ['Erode Turmeric Traders', 'Erode', 'Erode', 'CBE', 'Wholesale'],
  ['Nungambakkam Cafe & Bakes', 'Nungambakkam', 'Chennai', 'CHN', 'Hospitality'],
  ['Sivakasi Offset Printers', 'Sivakasi', 'Sivakasi', 'MDU', 'Manufacturing'],
  ['Perungudi Packaging Pvt Ltd', 'Perungudi', 'Chennai', 'CHN', 'Manufacturing'],
  ['Pollachi Coconut Mills', 'Pollachi', 'Pollachi', 'CBE', 'Manufacturing'],
  [null, 'Anna Nagar', 'Chennai', 'CHN', 'Residential'],
  [null, 'Anna Nagar', 'Madurai', 'MDU', 'Residential'],
  ['Royapettah Medicals', 'Royapettah', 'Chennai', 'CHN', 'Healthcare'],
  [null, 'Race Course', 'Coimbatore', 'CBE', 'Residential'],
  ['Thiruvanmiyur Sports Academy', 'Thiruvanmiyur', 'Chennai', 'CHN', 'Education'],
  ['Singanallur Logistics Yard', 'Singanallur', 'Coimbatore', 'CBE', 'Logistics'],
  ['Karaikudi Heritage Homestay', 'Karaikudi', 'Karaikudi', 'MDU', 'Hospitality'],
  ['Kodambakkam Studio Floors', 'Kodambakkam', 'Chennai', 'CHN', 'Media'],
  ['Vadavalli Public School', 'Vadavalli', 'Coimbatore', 'CBE', 'Education'],
  ['Saidapet Wholesale Traders', 'Saidapet', 'Chennai', 'CHN', 'Wholesale'],
  ['Mattuthavani Mobile Bazaar', 'Mattuthavani', 'Madurai', 'MDU', 'Retail'],
  [null, 'Kuniyamuthur', 'Coimbatore', 'CBE', 'Residential'],
  ['Vadapalani Car Care', 'Vadapalani', 'Chennai', 'CHN', 'Automotive'],
  ['Mettupalayam Riverside Resort', 'Mettupalayam', 'Mettupalayam', 'CBE', 'Hospitality'],
];

/**
 * Customers added directly (not from a lead): [name, company|null, area, city, branch, gstin?].
 * Companies get a sample GSTIN; home owners do not.
 */
export const CUSTOMERS = [
  ['Mr. Velmurugan S', 'Velmurugan Textiles', 'Washermanpet', 'Chennai', 'CHN'],
  ['Dr. Revathi Balaji', 'Sri Balaji Hospital', 'Ashok Nagar', 'Chennai', 'CHN'],
  ['Mr. Ramanathan K', 'Lotus Apartments Welfare Association', 'Besant Nagar', 'Chennai', 'CHN'],
  ['Mr. Mahaveer Jain', 'Arihant Traders', 'Sowcarpet', 'Chennai', 'CHN'],
  ['Ms. Jayanthi Rao', 'Greenfield Matriculation School', 'Pallavaram', 'Chennai', 'CHN'],
  ['Mr. Rajesh Kannan', null, 'Medavakkam', 'Chennai', 'CHN'],
  ['Mr. Joseph Antony', 'Bluewave Seafoods Pvt Ltd', 'Ennore', 'Chennai', 'CHN'],
  ['Ms. Kavitha Ramesh', null, 'KK Nagar', 'Chennai', 'CHN'],
  ['Mr. Aravind Iyer', 'Zenith Software Labs', 'Taramani', 'Chennai', 'CHN'],
  ['Mr. Prashanth Gowda', 'Silicon Square Offices', 'Koramangala', 'Bengaluru', 'CHN'],
  ['Mr. Kandasamy R', 'Kongu Engineering Works', 'Kurichi', 'Coimbatore', 'CBE'],
  ['Dr. Vasanthi Mohan', 'Vasanth Multispeciality Clinic', 'Ramanathapuram', 'Coimbatore', 'CBE'],
  ['Mr. Palanisamy V', 'Noyyal Textiles', 'Tiruppur', 'Tiruppur', 'CBE'],
  ['Mr. Dinesh Prabhu', null, 'Saravanampatti', 'Coimbatore', 'CBE'],
  ['Mr. Unnikrishnan P', 'Palakkad Rice Mills', 'Olavakkode', 'Palakkad', 'CBE'],
  ['Ms. Gomathi S', 'Kovai Medical Stores', 'Town Hall', 'Coimbatore', 'CBE'],
  ['Mr. Joel Fernandes', 'Hotel Nilgiri Residency', 'Charring Cross', 'Ooty', 'CBE'],
  ['Mr. Thirumalai N', 'Thirumalai Textiles', 'Goripalayam', 'Madurai', 'MDU'],
  ['Dr. Sundari Raman', 'Arasaradi Nursing Home', 'Arasaradi', 'Madurai', 'MDU'],
  ['Mr. Pandiyarajan M', 'Pandian Agencies', 'Main Bazaar', 'Virudhunagar', 'MDU'],
  ['Mrs. Lakshmi Sundar', null, 'SS Colony', 'Madurai', 'MDU'],
  ['Mr. Abdul Kareem', 'Rameswaram Lodge & Restaurant', 'East Car Street', 'Rameswaram', 'MDU'],
  ['Mr. Muthukumar T', 'Theni Cardamom Traders', 'Bodi Road', 'Theni', 'MDU'],
];

const GST_STATE = { 'Tamil Nadu': '33', Karnataka: '29', Kerala: '32', Telangana: '36', Maharashtra: '27', Odisha: '21', 'West Bengal': '19' };
const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
/** A well-formed sample GSTIN for a state (checksum not computed; clearly demo data). */
export function sampleGstin(state, i) {
  const code = GST_STATE[state] || '33';
  const pan = `AA${L[i % 24]}${L[(i * 7) % 24]}${L[(i * 11) % 24]}${String(1000 + ((i * 397) % 9000)).slice(-4)}${L[(i * 5) % 24]}`;
  const first14 = `${code}${pan}1Z`;
  return first14 + gstinCheckChar(first14); // a real check character, so the GSTIN passes "Fetch"
}
