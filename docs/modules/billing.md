# Billing & inventory

Quotations, proforma invoices, GST invoices, delivery challans and credit notes (core, in
`services/billing.service.js`) plus the `billing-plus` module (`backend/src/modules/billing-plus/`):
purchases, vendors, expenses, cash & bank accounts, stock automation, ledgers, credit control,
reports, print templates, PDFs and CSV import/export. Plan feature: `billing`.

## What it does

- **Stock follows documents.** Every change goes through `moveStock()` and is logged per document
  (`StockMove.ref`). Invoices take stock out while not cancelled; challans when issued/sent/converted;
  issued credit notes bring goods back; purchases bring stock in. Editing a document moves only the
  difference, cancelling or deleting reverses it. A challan converted to an invoice keeps the stock
  move and the invoice gets `stockMode: 'none'`. Insufficient stock → 409 unless negative stock is
  allowed in settings. Purchases whose goods were already sold cannot be cancelled.
- **Credit notes** can be linked to an invoice (`againstDocId`): the invoice balance and status
  include `amountCredited`; the total credited is capped at the invoice total; an invoice with issued
  credit notes cannot be cancelled until they are.
- **Purchases** (`PUR/<FY>/####`): vendor bill no., input GST as IGST when the vendor's state differs
  from the organization's, else CGST + SGST; payments to vendors against a bill or on account;
  optional update of each product's purchase price.
- **Expenses** by category (list kept in settings), paid from cash or bank, optional input GST,
  receipt attachments (`expense.receipt`).
- **Cash & bank accounts** with opening balances; customer payments, vendor payments, expenses and
  manual receipt / payment / contra entries post to the chosen account (or the default account for
  the payment mode). Statements with running balance.
- **Ledgers** for customers (opening balance from the billing profile, invoices, credit notes,
  payments) and vendors (opening, bills, payments), printable.
- **Credit control:** per-customer credit limit and credit days (`BillingProfile`; credit days are 0 to 30 everywhere, and an invoice's typed due date is at most 30 days after the invoice date: 422 `dueDate`). Creating an
  invoice through the API that exceeds the limit (or, if enabled, while bills are overdue) returns
  409 `CREDIT_LIMIT` unless the user holds `billing.approve` or an approval granted today exists.
  Requests notify approvers; decisions notify the requester; an approval is used by one invoice.
- **Reports** (JSON, CSV, print): sales register, GST summary (sales), HSN summary, item-wise sales &
  profit, customer-wise sales & balance, payments received, stock valuation, purchase register, GST
  summary (purchases / input credit), expenses by category, profit & loss.
- **Overview / Insights** tabs: month figures, receivables ageing, payables, cash & bank, low stock,
  monthly sales vs received vs purchases vs expenses, top products/customers, collection
  efficiency, DSO — all aggregated from the database.
- **Print & PDF:** browser print view and server PDF (`pdfkit`) in Classic, Modern (colour band),
  Thermal (80 mm) and GST format templates with logo, bank details, signature and a UPI QR
  (`qrcode`) for the balance due.
- **GST format** (`template: 'gst'`, `modules/billing-plus/pdf-gst.js` and
  `frontend/src/features/billing/PrintGst.tsx`) is a boxed A4 layout in two forms:
  - Invoices, challans and credit notes print as a tax invoice. It has seller, consignee and buyer
    blocks with state codes, and a reference grid (delivery note, payment terms, other references,
    vehicle). The items table has HSN, quantity with unit, rate, per, discount % and amount, followed
    by the tax, discount and round-off lines. Below come the amount in words, an HSN/SAC tax summary
    (IGST, or CGST + SGST) with the tax in words, the company PAN (from the GSTIN), bank details, a
    declaration and the signatory. Long bills continue on the next page.
  - Quotations and proformas print as a price sheet. It has the organization's name, address and
    GSTIN in bands, bill-to and ship-to blocks, the number and date with bank details, then the items,
    the tax by rate, the total in words, each terms line, a declaration and the signatory.
  - Purchases keep the Classic layout.
  - Boxes that have no field in MangoFlo stay blank to fill by hand: buyer's order no., dispatch doc
    no., destination and terms of delivery.
- **Supplier format** (`template: 'supplier'`, shown as "Tax invoice (supplier format)" in Billing settings):
  a boxed A4 tax invoice in the form a supplier sends: the seller's name, address, GSTIN, PAN and CIN on
  top, billed-to and shipped-to, the items, the tax lines, the HSN summary, the bank
  details, terms and signature. It is used for invoices, delivery challans and credit notes; a
  quotation or a pro forma still prints as the price sheet, and a purchase bill as Classic. The
  company's PIN code, second phone, PAN, CIN and Udyam number come from Settings (Business & GST
  details); a box left empty prints nothing. Any one document can be printed in another layout from its
  "Print layout" choice. The copy of a company invoice that a distributor or a dealer opens in its
  portal is always in this format, whatever template the company chose.
- **One sheet for the paper and the screen.** The supplier-format invoice is one neutral sheet made by
  the server (`modules/billing-plus/invoice-sheet.js`, with `invoice-sheet-doc.js` for the company's own
  documents; the type `InvoiceSheet`). Every string on it is what is printed, and every amount is
  already worked out from the books: the PDF (`pdf-supplier.js`) and the React paper
  (`frontend/src/features/billing/supplier`) only draw it and calculate nothing. If the amounts do not
  add up to the paisa the server refuses to make the sheet (500 `SHEET_MISMATCH`) and nothing is
  printed. Three sources use it: the company's own documents, a vendor's own tax invoice for a
  dispatch (`modules/vendor-invoices`), and the partner's copy of a company sale
  (`modules/partner-invoices`). **Print** opens the PDF, so the printed pages are the PDF's pages.
- **Ledger paper.** A ledger is also one server-made sheet (`LedgerSheet`,
  `modules/ledger-sheets/sheet.js`, drawn by `frontend/src/features/billing/ledger` and by
  `pdf-ledger-account.js` and `pdf-ledger-tally.js`), in two layouts: **Account** (date, type, voucher
  or bill number, account, debit, credit and a running balance with Dr or Cr) and **Tally** (two sides,
  debit and credit, with the closing balance on the smaller side). It is made for three books: the
  seller's copy of a customer, distributor or dealer, the company's books of a vendor, and the vendor's
  own books. The period is a financial year, a month, From and To, or all time (default: this financial
  year), and a ledger of more than 5,000 entries is refused with "Choose a shorter period". Staff open it
  from Customers or Vendors (a vendor's switch "Vendor's copy" shows the vendor's own books), a
  distributor or dealer from Money, and a vendor from its Ledger page. Partners > Monthly ledger has a
  Ledger and a Financial year button on every line.
- **Line descriptions:** each line can carry a multi-line `description` (serial numbers, warranty,
  model details). It prints under the item name in every template and is kept when a document is
  converted.
- **CSV import** (preview with row errors and duplicates → commit) and **export** for products,
  customers and vendors.

## Endpoints (all under `/api/v1`)

| Method & path | Permission |
| --- | --- |
| GET `/billing/overview`, `/billing/insights`, `/billing/tab-counts` | billing.view |
| GET `/billing/docs/:id/pdf?template=&download=1`, `/billing/docs/:id/print-data` | billing.view |
| GET `/billing/docs/:id/sheet` (an invoice, a challan or a credit note as the supplier-format sheet; a purchase bill is 404, a quotation or a pro forma 409) | billing.view |
| POST `/billing/docs/:id/delivery` | billing.edit |
| GET `/billing/credit-check?customerId=&amount=` | billing.create |
| GET / POST `/billing/credit-approvals` | billing.view / billing.create |
| POST `/billing/credit-approvals/:id/decide` | billing.approve |
| GET / PUT `/billing/settings` | billing.view / settings.manage |
| GET `/billing/customers` | billing.view + customers.view |
| GET `/billing/customers/export` | customers.export |
| GET / PUT `/billing/customers/:id/profile` | billing.view / customers.edit + billing.approve |
| GET `/billing/ledger/customer/:id` | billing.view |
| GET `/billing/ledger/customer/:id/sheet`, `/pdf` (`month`, `fy`, `from`, `to`, `all`, `style=tally\|account`; `/pdf` also `download=1`) | billing.view |
| GET, POST `/billing/vendors`; GET, PATCH, DELETE `/billing/vendors/:id` | vendors.view / create / edit / delete |
| GET `/billing/vendors/export` | vendors.view + billing.export |
| GET `/billing/ledger/vendor/:id` | vendors.view |
| GET `/billing/ledger/vendor/:id/sheet`, `/pdf` (the same query, and `books=company\|vendor`) | vendors.view |
| GET, POST `/billing/purchases`; GET `/billing/purchases/:id`, `/:id/pdf` | purchases.view / create |
| PATCH `/billing/purchases/:id`, POST `/:id/cancel`, POST `/:id/payments` | purchases.edit |
| DELETE `/billing/purchases/:id` | purchases.delete |
| GET `/billing/vendor-payments`; POST, DELETE `/billing/vendor-payments[/:id]` | purchases.view / purchases.edit |
| GET, POST `/billing/expenses`; PATCH, DELETE `/billing/expenses/:id` | expenses.view / create / edit / delete |
| GET / PUT `/billing/expense-categories` | expenses.view / expenses.edit |
| GET `/billing/accounts`, `/billing/accounts/:id/statement` | accounts.view |
| GET `/billing/accounts/pick` | any of accounts.view, payments.create, purchases.edit, expenses.create, expenses.edit |
| POST, PATCH, DELETE `/billing/accounts[/:id]`; POST, DELETE `/billing/account-entries[/:id]` | accounts.manage |
| GET `/billing/inventory`, `/billing/inventory/:id/log` | inventory.view |
| POST `/billing/inventory/adjust`, `/billing/inventory/bulk` | inventory.adjust |
| GET `/billing/reports`, `/billing/reports/:key` (`?format=csv` also needs reports.export) | reports.view (+ the report's own area permission) |
| GET `/billing/products/export` | products.view + billing.export |
| GET `/billing/import/:kind/template`, POST `/billing/import/:kind/preview`, `/commit` | `<kind>.create` (products, customers, vendors) |

Core endpoints keep their shape; additions: `POST /billing/docs` accepts `issue`, `stockMode`,
`againstDocId`; status `Issued` for challans and credit notes; `POST /payments` accepts `accountId`;
products accept `brand`, `description`, `purchasePrice`, `trackStock`, `lowStockAt`, `photoId`,
`openingStock` (create only).

## Screens

`/billing` tabs (deep-link with `?tab=`; hidden without permission): Overview · Insights · Invoices ·
Quotations · Proforma · Challans · Credit notes · Purchases · Expenses · Products · Inventory ·
Customers · Vendors · Reports · Settings. Pages: `/billing/purchases/new|:id|:id/edit`,
`/billing/accounts`, `/billing/accounts/:id`, `/billing/ledger/customer|vendor/:id`, plus the core
document editor/view.

## Settings (`billing.settings`)

Bank accounts printed on documents (first one printed), UPI ID and payee name, default terms per
document type, logo (`billing.logo`) and signature (`billing.signature`) with signatory name,
template (classic / modern / thermal / gst / supplier) and accent colour, jurisdiction city (printed as
"SUBJECT TO <CITY> JURISDICTION" in the GST format; blank leaves it out), allow negative stock, credit control
(enforce limit, block when overdue, default credit days (0 to 30), grace days), expense categories.

The vendor's tax invoice, the vendor's and partners' ledgers and the partner's copy of a company invoice are
served to the portals by `modules/vendor-invoices`, `modules/vendor-identity`, `modules/ledger-sheets` and
`modules/partner-invoices`; their routes are in [../API_DOCUMENTATION.md](../API_DOCUMENTATION.md) and the
generated OpenAPI spec, and their records in [../DATABASE_SCHEMA.md](../DATABASE_SCHEMA.md).

## Integration points

- Service tickets: call `billing.createDoc(ctx, { ..., stockMode: 'none' })` when parts were already
  issued to the job with job stock moves, so the invoice does not take them out again.
  `billing.recordPayment` accepts `accountId`.
- Sending invoices (WhatsApp / email): use `GET /billing/docs/:id/pdf?download=1` or
  `renderPdf(ctx, id)` from `modules/billing-plus/pdf.js`.
- Dashboard tiles: `GET /billing/overview` (sections appear only with their permission).

## Known limits

- Overview ageing uses `$dateDiff` (MongoDB 5.0 or newer).
- PDFs use the built-in Helvetica font, so the rupee sign prints as “Rs.”; only PNG/JPEG logos and
  signatures are drawn.
- Payments recorded before accounts existed are not linked to an account (the accounts page shows
  their total); the demo seed links them by mode.
- Credit control is enforced on API invoice creation and conversion to invoice; invoices created
  internally by other modules are not blocked.
- One stock location (no warehouses/batches/serial numbers).
