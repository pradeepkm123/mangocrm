import { gstinCheckChar } from '../../src/modules/serviceops/gstin.js';

/**
 * MADE-UP parties for the tests of the supplier-format invoice and the ledgers (invoice-sheet, supplier-layout, vendor-invoice,
 * partner-invoice, ledger-sheet, ledger-layout, ...). Nothing here is real: no name, number, address or bank belongs to any company.
 * Every GSTIN is built with the repo's own check-character helper (`gstinCheckChar`) so it passes `gstinProblem`.
 *
 * The bodies are shaped for the API the way the existing tests send them (rupees, not paise):
 *   PATCH /settings/organization  <- COMPANY (+ COMPANY_EXTRA once the identity fields exist: pincode, altPhone, pan, cin, udyam)
 *   POST  /customers              <- CUSTOMERS.*, DISTRIBUTOR, DEALER (then POST /partners/network { customerId, kind })
 *   POST  /billing/vendors        <- VENDOR, VENDOR_SAME_STATE (+ VENDOR_IDENTITY once the vendor identity fields exist)
 *   POST  /billing/docs           <- { type, customerId, items: [line()], dispatch: DISPATCH }
 */

/** A GSTIN that passes the check digit: the first 14 characters (state, PAN, entity number, 'Z') plus the check character. */
export const gstin = (first14) => first14 + gstinCheckChar(first14);

/** Made-up PANs (five letters, four digits, a letter). The 4th letter says what kind of holder: C company, F firm, P person. */
export const PAN = {
  company: 'AAACM1001A',
  vendor: 'AABCV2002B',
  vendorSameState: 'AABCV2003C',
  local: 'AABFK3001D',
  outstate: 'AABCH4001E',
  distributor: 'AABCD5001F',
  dealer: 'AABFE6001G',
};

/** Made-up GSTINs: the state code is the first two digits (33 Tamil Nadu, 29 Karnataka, 32 Kerala, 27 Maharashtra, 28 and 37 Andhra Pradesh). */
export const GSTIN = {
  company: gstin(`33${PAN.company}1Z`),            // the company (Tamil Nadu)
  vendor: gstin(`29${PAN.vendor}1Z`),              // a vendor in another state (Karnataka): its invoice to the company is inter-state
  vendorSameState: gstin(`33${PAN.vendorSameState}1Z`), // a vendor in the company's state: its invoice is CGST + SGST
  local: gstin(`33${PAN.local}1Z`),                // a customer in the company's state
  outstate: gstin(`32${PAN.outstate}1Z`),          // a customer in another state (Kerala)
  distributor: gstin(`27${PAN.distributor}1Z`),    // a distributor (Maharashtra)
  dealer: gstin(`33${PAN.dealer}1Z`),              // a dealer in the company's state
  apOld: gstin('28AABCA7001H1Z'),                  // Andhra Pradesh, the old code 28
  apNew: gstin('37AABCA7002J1Z'),                  // Andhra Pradesh, the new code 37: the same state as 28
};

export const CIN = 'U12345TN2010PTC123456';
export const UDYAM = 'UDYAM-TN-02-0001234';

/** The company, as PATCH /settings/organization takes it today. */
export const COMPANY = {
  legalName: 'Made Up Industries Pvt Ltd',
  state: 'Tamil Nadu',
  gstin: GSTIN.company,
  address: '12 Sample Road\nMade Up Nagar\nSample City',
  phone: '9000000001',
  email: 'accounts@madeup-industries.example',
};
/** The company's identity fields that the supplier format adds (they need the identity schema: saving them before it exists is refused). */
export const COMPANY_EXTRA = { pincode: '600099', altPhone: '9000000002', pan: PAN.company, cin: CIN, udyam: UDYAM };

/** A bank line of the billing settings (`banks[]`) and of a cash & bank account: made-up name, number and IFSC. */
export const COMPANY_BANK = { label: 'Made Up Bank', holder: 'Made Up Industries Pvt Ltd', bankName: 'Made Up Bank', accountNo: '000011112222', ifsc: 'MADE0000001', branch: 'Sample Branch' };

/** A vendor in another state (its invoice to the company is IGST). Shaped for POST /billing/vendors. */
export const VENDOR = {
  name: 'Acme Traders',
  company: 'Acme Traders Private Limited',
  contactPerson: 'Meera Acme',
  phone: '9000000021',
  email: 'billing@acme-traders.example',
  gstin: GSTIN.vendor,
  pan: PAN.vendor,
  state: 'Karnataka',
  city: 'Sample Town',
  address: '4 Vendor Lane\nMade Up Layout',
  bank: { holder: 'Acme Traders Private Limited', accountNo: '000033334444', ifsc: 'MADE0000002', bankName: 'Made Up Bank', branch: 'Sample Branch' },
};
/** The same kind of vendor in the company's own state (its invoice is CGST + SGST). */
export const VENDOR_SAME_STATE = {
  ...VENDOR,
  name: 'Bright Supplies',
  company: 'Bright Supplies LLP',
  email: 'billing@bright-supplies.example',
  phone: '9000000022',
  gstin: GSTIN.vendorSameState,
  pan: PAN.vendorSameState,
  state: 'Tamil Nadu',
  city: 'Sample City',
  bank: { holder: 'Bright Supplies LLP', accountNo: '000055556666', ifsc: 'MADE0000003', bankName: 'Made Up Bank', branch: 'Sample Branch' },
};
/** The vendor's printing fields that the supplier format adds (they need the vendor identity schema). */
export const VENDOR_IDENTITY = {
  pincode: '560099',
  phone2: '9000000023',
  cin: 'U98765KA2012PTC654321',
  udyam: 'UDYAM-KA-03-0004321',
  invoiceTerms: 'Goods once sold will not be taken back.\nInterest at 18% a year is charged on late payment.',
  jurisdiction: 'Sample Town',
  invoiceBankLine: 'Made Up Bank, Sample Branch, A/C NO. 000033334444, IFSC MADE0000002',
};

/** Customers for POST /customers. */
export const CUSTOMERS = {
  // in the company's state: CGST + SGST
  local: { name: 'Anand Retail', company: 'Anand Retail Stores', state: 'Tamil Nadu', gstin: GSTIN.local, address: '7 Bazaar Street\nSample City', city: 'Sample City', pincode: '600010', phone: '9000000031', whatsapp: '9000000032', email: 'orders@anand-retail.example' },
  // in another state: IGST
  outstate: { name: 'Harbour Lights Stores', state: 'Kerala', gstin: GSTIN.outstate, address: '4 Beach Road\nSample Harbour - 682099', city: 'Sample Harbour', pincode: '682099', phone: '9000000033', email: 'buy@harbour-lights.example' },
  // no GSTIN: the label prints with nothing after it
  unregistered: { name: 'Walk In Buyer', state: 'Tamil Nadu', address: '5 Corner Lane', phone: '9000000034' },
  // a name in Tamil: shown on the screen, drawn as "?" in a PDF
  tamil: { name: 'அன்பு கடை', state: 'Tamil Nadu', gstin: gstin(`33AABFT8001K1Z`), address: '9 Temple Street\nSample City', phone: '9000000035' },
};
/** A customer with a shipping address of its own. */
export const CUSTOMER_SHIP_TO = { name: 'Lakeside Depot', company: 'Lakeside Depot Co', state: 'Andhra Pradesh', gstin: GSTIN.apNew, address: '8 Lake Road\nSample Lakeside', city: 'Sample Lakeside', pincode: '500099', shippingAddress: '22 Warehouse Road\nSample Port', phone: '9000000036' };

/** A distributor and a dealer (customers first; then POST /partners/network { customerId, kind: 'distributor' | 'dealer' }). */
export const DISTRIBUTOR = { name: 'Summit Distributors', company: 'Summit Distributors Pvt Ltd', state: 'Maharashtra', gstin: GSTIN.distributor, address: '31 Trade Centre\nSample Metro', city: 'Sample Metro', pincode: '400099', phone: '9000000041', whatsapp: '9000000042', email: 'accounts@summit-distributors.example' };
export const DEALER = { name: 'Corner Dealer', company: 'Corner Dealer & Sons', state: 'Tamil Nadu', gstin: GSTIN.dealer, address: '3 Market Road\nSample City', city: 'Sample City', pincode: '600020', phone: '9000000051', email: 'shop@corner-dealer.example' };

/** A line of a document for POST /billing/docs (rupees). */
export const line = (over = {}) => ({ name: 'Dome camera', hsn: '85258900', qty: 12, unit: 'Nos', unitPrice: 1250, gstRate: 18, ...over });

/** The "Dispatch and reference details" of a document (made-up). */
export const DISPATCH = {
  deliveryNote: 'DN-1001', paymentTerms: '30 Days', buyerOrderNo: 'PO/2026/0042', buyerOrderDate: '2026-12-01',
  dispatchDocNo: 'LR-5501', dispatchedThrough: 'Speedy Carriers', destination: 'Sample Harbour',
};

/**
 * The three worked examples of the ledger design (B.11.4), in paise, so the ledger tests use the same made-up numbers.
 * `tally` = a distributor's account, `all` = how the closing relates to the credit tile, `account` = a vendor's account.
 */
export const LEDGER_EXAMPLES = {
  // Example 1: profile opening 5,000 Dr; before 1 April billed 20,000 and received 22,000 (opening 3,000 Dr). In the period: invoice A 11,800 Dr on 12-Apr,
  // one receipt of 8,000 over two invoices (5,000 + 3,000) on 15-Apr, a credit note (a return) of 1,180 on 20-Apr, an advance of 2,000 by UPI on 25-Apr, invoice B 5,900 Dr on 28-Apr.
  tally: { profileOpening: 500000, beforeBilled: 2000000, beforeReceived: 2200000, opening: 300000, invoiceA: 1180000, receiptParts: [500000, 300000], receipt: 800000, creditNote: 118000, advance: 200000, invoiceB: 590000, debitTotal: 2070000, creditTotal: 1118000, closing: 952000 },
  // Example 2 (all time): profile opening 5,000; invoice X 11,800; invoice Y 5,900; a receipt of 8,000 applied to X; an advance of 2,000; a credit note of 1,180 not linked to an invoice.
  all: { profileOpening: 500000, invoiceX: 1180000, invoiceY: 590000, receiptOnX: 800000, advance: 200000, creditNote: 118000, closing: 1152000, aging: 970000 },
  // Example 3: vendor opening 1,000; before the period bills 4,000 and payments 2,500 (opening 2,500 Dr). 05-May bill 11,800, 12-May payment 10,000, 20-May debit note 500, 28-May advance 5,000, 30-May bill 2,360.
  account: { vendorOpening: 100000, beforeBills: 400000, beforePayments: 250000, opening: 250000, bill1: 1180000, payment: 1000000, note: 50000, advance: 500000, bill2: 236000, debitTotal: 1416000, creditTotal: 1550000, closing: 116000 },
};
