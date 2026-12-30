# Vendor supply chain: requests, credit, serials, inspection, claims, sales-through — plan and progress

The brief "MangoFlo – Advanced Vendor, Credit & Serial Number Management" (30 December 2026), built on the partner network ([PARTNER_NETWORK_PLAN.md](PARTNER_NETWORK_PLAN.md)). Every name in demo data is invented. The sample names in the brief (a vendor, a distributor) are examples only and are not used.

## Progress

| Phase | What | State |
|---|---|---|
| 1 | Requests for quotation to vendors; vendor quotes; accepting a quote makes the order | built: `procure/quotes.js`, `VendorQuote`, Buying → Quotes, portal → Requests; `tests/procure-vendor-quotes.test.js` (3) |
| 2 | Vendor credit account: overview, limit increase requests the vendor decides, limit alerts, debit and credit notes with approval, using an advance on later bills | built: `procure/credit.js`, `CreditLimitRequest`, `VendorNote`, the Credit section of a vendor's window, portal → Credit; `tests/procure-vendor-credit.test.js` (3) |
| 3 | Dispatch documents: the vendor's invoice (file), the expected serial numbers, duplicate checks, invoice against order against receipt | built: `procure/dispatch.js`, `DispatchSerial`, `VendorInvoice`, portal → an order → Dispatch, Buying → an order; `tests/procure-vendor-dispatch.test.js` (2) |
| 4 | Goods receipt with inspection: serials scanned into MangoFlo, passed or damaged, quarantine, stock approved after inspection; camera scanning and CSV import | not started |
| 5 | Shortage and damage claims, returns and replacements, settled by replacement or debit note | not started |
| 6 | Sending verified stock to distributors by serial; sales-through records for the vendor with the distributor and price kept back | not started |
| 7 | Each serial's whole life, vendor warranty, Warranty & Service link | not started |
| 8 | Vendor portal dashboard and reports, staff reports, reminder rules, isolation and confidentiality tests, concurrency, load test, security review, demo data | not started |

## What already exists (code map, 30 December 2026)

- **Orders to vendors:** the vendor accepts, declines and dispatches with tracking; credit, advance or on-delivery terms; payments against the order (section 13 of the partner plan).
- **Payments:** full, partial, several payments on one bill, one payment spread over several bills, advances held on an order and put on its bill (`billing-plus/purchases.js`, `spread.js`, `procure/payments.js`).
- **Vendor credit fields:** `Vendor.creditDays` and `creditLimit` (paise). The limit is shown to the vendor but never checked.
- **Files:** MongoDB GridFS (`services/files.service.js`, `FileObject`), up to 10 MB. Portal logins cannot upload today.
- **Serial register:** `SerialUnit` and `SerialEvent` (`partners/model.js`). A unit's MangoFlo life starts when stock is sent to a partner. No vendor, receipt or batch on a unit.
- **Approvals:** the Mango approval queue (`assist/approvals.js`), customer credit approvals, purchase request decisions.
- **Rules:** `rules/catalog.js`; vendors get event notices only.

## Decisions taken for this build

1. **Serial numbers of goods bought through MangoFlo purchase orders are scanned into MangoFlo at goods receipt.** The brief asks for it (warehouse scanning, inspection, vendor serial lists, sales-through). The inventory software stays read only; older stock keeps its record there, and the serial search still shows that record beside MangoFlo's. This narrows decision 3 (a) of the partner plan to stock not bought through MangoFlo orders.
2. **Files stay in MongoDB (GridFS)**, as today: nothing new to sign up for, and files survive a redeploy.
3. **A vendor's credit limit changes only when the vendor approves**, for a vendor with portal access. A vendor without portal access is edited by staff as before.
4. **Limit alerts, not blocks:** an order or bill that takes the company past a vendor's limit is allowed, flagged, and both sides are told.
5. **Financial adjustments need approval:** a debit or credit note counts only after someone with `settings.manage` approves it. A Super Admin's own note is approved as they record it, and the approval is written down.
6. **Sales-through is by serial number** (and by batch for goods received with a batch). The vendor sees the product, quantity, serials, date and status. It never sees the buyer, its contacts, GSTIN, address, price or margin: those fields are not in the reply at all, and a test checks it.
7. **Nothing is sent or settled unless it was:** a vendor's answer, a replacement or a note counts only when the record says so.

## Phases in detail

### Phase 1: requests for quotation
- **Staff (Billing → Buying):** from an approved purchase request, or directly (Super Admin), **Ask for quotes** sends the lines to one or more vendors. A request raised by the Super Admin with a vendor chosen can be sent to that vendor at once.
- **Vendor (portal → Requests):** sees each request; enters the quantity it can supply, its price and GST per line, delivery days, payment terms (credit with days, advance, on delivery), how long the quote is valid, and a note; or declines with a reason. It can revise its quote until the company decides.
- **Staff compare** the quotes for one request side by side and **accept** one: a purchase order is made from it (the vendor's prices, quantities and terms) and sent to the vendor to confirm; the other quotes are closed as not chosen.
- Each step tells the other side. Tests cover isolation, two accepts at once, and revising.

### Phase 2: vendor credit account
- **Overview** for staff and vendor: limit, used (outstanding payable), available, percentage used, overdue, advance held, credit days, next due date.
- **Limit increase request:** staff raise it (current, additional, requested, outstanding, available after); the vendor approves, approves part, or rejects; the limit changes only then. While a vendor has portal access its limit cannot be edited directly.
- **Alerts:** a credit order or bill that goes past the limit is flagged on the page, and staff and the vendor's logins are told.
- **Debit and credit notes** (`VendorNote`): reduce what is owed, against a bill or on account; approval as in decision 5; on the vendor's ledger and statement, both sides.
- **Advance on later bills:** money paid ahead on account is put on a later bill with one click.
- **As built:**
  - *Used* is what is owed on bills plus what is ordered on credit and not billed yet; *available* is the limit less that. Orders paid in advance or on delivery do not use credit.
  - A request is raised by anyone with `vendors.edit`, only for a vendor with portal access, one waiting at a time. The vendor's decision and the new limit are saved in one transaction, and only if the limit is still the one the request was made against. Two answers at once: one wins.
  - The alert comes back with the order or bill (a warning on screen). Staff with `purchases.edit` and the vendor's logins are told once, when the limit is crossed.
  - An approved note is settled by rows of kind `note` (mode "Debit note" or "Credit note", no cash or bank account). They count in the bill and the vendor's balance and ledger. They are never in the payments list, the money book or cash flow, and are never deleted as payments: cancelling the note takes them off again (`settings.manage` for an approved note).
  - A vendor's credit note number is not recorded twice. A note is never more than its bill.
  - Staff routes: `GET /procure/vendors/:id/credit`, `POST /procure/vendors/:id/credit-requests`, `POST /procure/credit-requests/:id/withdraw`, `POST /procure/vendors/:id/apply-credit`, `GET|POST /procure/vendor-notes`, `POST /procure/vendor-notes/:id/approve|cancel`. Portal: `GET /portal/vendor/credit`, `POST /portal/vendor/credit-requests/:id/decide`.
  - Not built: approval of ordinary payments above an amount. Payments are recorded by `purchases.edit` as before.

### Phase 3: dispatch documents
- On each dispatch the vendor can add its invoice (number, date, amount, the file), the quantities in the dispatch, and the serial numbers per line (typed, scanned, pasted from a sheet).
- Duplicate checks: a serial twice in one dispatch, already in the company's register, or on another open dispatch; an invoice number the vendor has used before.
- Staff see the invoice and serials on the order; recording the bill starts from the vendor's invoice. The order shows ordered, received and invoiced side by side and flags differences.
- **As built:**
  - A dispatch may list, per order line, the quantity in it (never more than is left to dispatch) and its serial numbers (up to 2,000 a line, 5,000 a dispatch). When serials are given there is one per unit. The portal reads them typed, from a barcode scanner (one per line), pasted, or from a CSV or text file. A dispatch with no lines still works as before (transport and tracking only).
  - Serials are compared in capitals with spaces taken out. Refused, with the serials named: twice in the dispatch; already in the company's serial register; listed on another dispatch that is still live. A unique index on live listed serials stops two dispatches at once from taking the same one.
  - The invoice: number, date (not in the future), amount and up to 5 files (PDF, JPEG, PNG or WebP, 10 MB each; `POST /portal/vendor/files`, rate limited). An invoice number is compared with only letters and digits ("inv 77" is "INV-77"), and a vendor cannot use one twice (a unique index).
  - Staff see each dispatch's lines, serials and invoice files on the order. The bill starts from the vendor's invoice not billed yet (its number and date), and a bill number already on another bill of the vendor is refused. The bill is still made from the goods received, at the order's prices.
  - *Order, invoice and bill* on the order: ordered, dispatched, vendor invoiced and billed in money; on the way per line. Flagged: more received than dispatched, more billed than received, an invoice that differs from its own dispatch at the order's prices (by more than a rupee), and a bill that differs from the vendor's invoice it was made from.
  - Cancelling an order withdraws its listed serials, so they can be listed again.

### Phase 4: goods receipt with inspection
- **Receive with inspection:** scan the serials that arrived (handheld scanner, phone camera, CSV or Excel list, typing). They are compared with the vendor's list: missing and unexpected serials are shown.
- **Inspect:** each unit or quantity is passed or marked damaged (reason, photos). Damaged goods go to quarantine.
- **Approve stock:** only passed goods are added to stock. Units waiting for inspection and quarantined units cannot be sent or sold.
- The simple receipt without inspection keeps working as today.

### Phase 5: shortage and damage claims
- After a receipt, missing goods make a shortage report and damaged goods a damage claim, sent to the vendor with the serials and photos.
- The vendor acknowledges and settles by replacement (a replacement dispatch, received against the claim) or by a debit note. Returning damaged goods to the vendor is recorded.
- The claim closes when it is settled. Every step is in its history.

### Phase 6: allocation and sales-through
- Sending stock to a distributor checks each serial is in the company's stock and passed inspection.
- Each sale makes a sales-through record for the vendor the units came from (decision 6). The vendor's portal lists them.
- Staff see, per vendor and product, how the verified stock was allocated.

### Phase 7: lifecycle and warranty
- One serial's timeline: listed by the vendor, order confirmed, dispatched, received, verified, inspected, allocated, sold, warranty, service.
- Vendor warranty months per vendor or quote line; a unit's vendor warranty end date; a warranty case shows whether the vendor's warranty still covers it.

### Phase 8: dashboards, reports, rules, hardening
- Vendor dashboard: requests waiting, orders, sales-through, claims, credit.
- Reports: vendor performance (lead time, on time, fill rate, damage rate), open orders, receipts, stock by serial, sales-through by vendor; the vendor's own reports.
- Rules: quote not answered, claim not settled, replacement pending, credit nearly used.
- Isolation and confidentiality tests for every new record, concurrency tests, a load test on this machine, an independent security review, and demo data.

## Not in this build
- E-way bills and e-invoice (IRN) need a GST service provider.
- Writing to the inventory software: it stays read only.
- Double-entry accounting: as before, balances come from bills, payments and notes.
