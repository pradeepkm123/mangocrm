# Vendor supply chain: requests, credit, serials, inspection, claims, sales-through — plan and progress

The brief "MangoFlo – Advanced Vendor, Credit & Serial Number Management" (30 December 2026), built on the partner network ([PARTNER_NETWORK_PLAN.md](PARTNER_NETWORK_PLAN.md)). Every name in demo data is invented. The sample names in the brief (a vendor, a distributor) are examples only and are not used.

## Progress

| Phase | What | State |
|---|---|---|
| 1 | Requests for quotation to vendors; vendor quotes; accepting a quote makes the order | built: `procure/quotes.js`, `VendorQuote`, Buying → Quotes, portal → Requests; `tests/procure-vendor-quotes.test.js` (3) |
| 2 | Vendor credit account: overview, limit increase requests the vendor decides, limit alerts, debit and credit notes with approval, using an advance on later bills | built: `procure/credit.js`, `CreditLimitRequest`, `VendorNote`, the Credit section of a vendor's window, portal → Credit; `tests/procure-vendor-credit.test.js` (3) |
| 3 | Dispatch documents: the vendor's invoice (file), the expected serial numbers, duplicate checks, invoice against order against receipt | built: `procure/dispatch.js`, `DispatchSerial`, `VendorInvoice`, portal → an order → Dispatch, Buying → an order; `tests/procure-vendor-dispatch.test.js` (2) |
| 4 | Goods receipt with inspection: serials scanned into MangoFlo, passed or damaged, quarantine, stock approved after inspection; camera scanning and CSV import | built: `procure/inspect.js`, Buying → Goods receipts, an order → Goods that arrived; `tests/procure-inspection.test.js` (2) |
| 5 | Shortage and damage claims, returns and replacements, settled by replacement or debit note | built: `procure/claims.js`, Buying → Claims, a receipt → Claim from the vendor, the vendor portal's Claims; `tests/procure-claims.test.js` (3) |
| 6 | Sending verified stock to distributors by serial; sales-through records for the vendor with the distributor and price kept back | built: `procure/sales.js`, `SalesThrough`, a vendor's window → Their goods, portal → Sales-through; `tests/procure-sales-through.test.js` (1) |
| 7 | Each serial's whole life, vendor warranty, Warranty & Service link | built: vendor warranty months, the unit's end date, the staff serial search from the vendor's order on, the vendor's warranty on claims and warranty cases |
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
- **As built:**
  - **Receiving** (`POST /procure/orders/:id/receive`, the same route as before). Each line may now carry:
    - its serials, one per unit, up to 2,000 a line and 5,000 a receipt;
    - its batch or lot.
  - The receipt may also name the vendor's dispatch the goods came with, and ask for inspection. A receipt with none of these works as before.
  - **How serials are read:** typed, from a handheld scanner (one per line), pasted, from a CSV, Excel (.xlsx) or text file (the first column), or with the phone's camera. The camera button shows only where the browser reads barcodes itself (Chrome on Android, for one); nothing is installed.
  - **How serials are compared:** in capitals, with spaces taken out, as on the vendor's list. Refused, with the serials named:
    - scanned twice;
    - a different count from the quantity;
    - already in the serial register;
    - listed by the vendor on another order (receive them on that order);
    - listed for another line of this order.
  - **Missing and unexpected:**
    - With the dispatch chosen, what it listed and was not scanned is **missing**. Its listing is freed, and the receipt keeps the list.
    - A missing serial that turns up on a later receipt of the order is received after all, and is taken off the first receipt's missing list.
    - A scanned serial on a line the vendor listed serials for, but not on its list, is **unexpected**. On a line it listed nothing for, nothing is compared.
  - **Units:** each serial becomes a unit in the serial register, held by the company. It records the vendor, the order, the receipt and the batch, and its history starts with "Received from the vendor". This is decision 1.
  - **Stock:**
    - *Without inspection:* everything goes into stock at once, as before, and the units are in stock.
    - *With inspection:* nothing goes into stock, and the units wait for inspection.
    - What arrived counts as received on the order either way, so the vendor's bill is for all of it. Damage is settled by a claim (phase 5).
  - **Inspecting** (`POST /procure/receipts/:id/inspect`). It is done in steps, and what is decided stays decided:
    - Units with serials are passed or marked damaged, by serial. Goods without serials are passed or damaged by quantity.
    - Damage needs a reason, and can carry up to 10 photos (images only, uploaded for `grn.photo`).
    - Passed goods go into stock at the order's price. The receipt's stock moves always equal what has passed, product by product.
    - Damaged units go to quarantine, with the reason, the photos, and who decided and when.
    - The receipt is done when nothing is left. Each step is in the receipt's history and each unit's.
    - Two inspections at once decide a unit once; the other is told it was decided a moment ago.
  - **Who:**
    - Receiving and inspecting need `purchases.create` or `inventory.adjust`, as receiving did.
    - Reading receipts (`GET /procure/receipts?state=inspecting`, `GET /procure/receipts/:id`) needs `purchases.view` or `inventory.view`.
  - **Sending:** the company sends a unit it holds: in its stock, or returned to it by a partner. A unit waiting for inspection or in quarantine is refused, and the reason is named.
  - **Partners:** the receipt and inspection steps have no partner on either side, so no distributor or dealer ever sees them. Staff see the whole history in the serial search.
  - **Not built:** releasing a quarantined unit after repair. Phase 5 settles damaged units with the vendor.

### Phase 5: shortage and damage claims
- After a receipt, missing goods make a shortage report and damaged goods a damage claim, sent to the vendor with the serials and photos.
- The vendor acknowledges and settles by replacement (a replacement dispatch, received against the claim) or by a debit note. Returning damaged goods to the vendor is recorded.
- The claim closes when it is settled. Every step is in its history.
- **As built:**
  - **Raising** (`POST /procure/claims`, needs `purchases.edit`), from a goods receipt (its window: "Claim from the vendor"):
    - *Shortage by serial:* serials on the receipt's missing list (listed by the vendor and not scanned).
    - *Shortage by quantity:* for goods without serials, when the receipt named the vendor's dispatch: up to what the dispatch said, less what came and what is claimed already.
    - *Damage by serial:* units of the receipt in quarantine.
    - *Damage by quantity:* for goods without serials, up to what was marked damaged at inspection, less what is claimed already.
    - A unit or quantity is claimed once (claims withdrawn do not count). This is checked inside the claim's transaction, which touches the receipt first, so two claims raised at once cannot claim the same goods.
    - Its value is the quantity at the order's price, with the order's GST. A claim number is `VC/<year>/<n>`.
    - Photos: the inspection's photos of the claimed units and quantities go with it, and more can be added (images uploaded for `grn.photo`).
    - Damaged units get a "Damage claimed from the vendor" step in their history. The vendor is told in its portal.
  - **The vendor** (`/portal/vendor/claims`, `/portal/vendor/claims/:id`, `POST /portal/vendor/claims/:id/answer`):
    - It sees its own claims only (partner scope `VendorClaim`: its vendor id), with the photos. It is not told the names of the company's staff.
    - It agrees, or disputes with the reason, and may change its answer until the claim is settled. Staff with `purchases.edit` are told.
  - **Settling:**
    - *Replacement* (`POST /procure/claims/:id/replacement`, needs `purchases.create` or `inventory.adjust`): a goods receipt against the claim, with serials and inspection like any receipt.
      - A shortage's replacement is goods still to come on the order: it counts as received and is billed with the order.
      - A damage claim's replacement comes in free: the damaged goods were received and billed already, so it does not count on the order again and is never billed twice.
      - A unit sent back to the vendor may come back as its own replacement: its record in the register is reused.
      - The claim is settled when every line is replaced. A serial claimed missing that turns up on an ordinary receipt counts as its replacement too.
    - *Debit note* (`POST /procure/claims/:id/debit-note`, needs `purchases.edit`; damage only):
      - The claim's value, or an amount agreed. It is set against the order's bill when the bill is large enough, otherwise held on account with the vendor.
      - It settles the claim when it is approved: at once for the Super Admin, else when the Super Admin approves it.
      - While it waits, no replacement is received and the claim cannot be withdrawn. Cancelling the note opens the claim again.
    - *Not coming* (`POST /procure/claims/:id/short`; shortage only): settled with what was agreed. Bills are made from what arrived, so these goods were never billed.
    - A shortage is never settled by a debit note, for the same reason.
  - **Sent back** (`POST /procure/claims/:id/return`, needs `purchases.edit` or `inventory.adjust`; damage only): how and the tracking number. The quarantined units become "sent back to the vendor" and can never be sent to a partner. Each gets the step in its history.
  - **Withdrawn** (`POST /procure/claims/:id/cancel`, with the reason): only while no debit note, replacement or return is on it.
  - **Reading:** `GET /procure/claims` (open, settled or all) and `GET /procure/claims/:id` need `purchases.view`. A receipt's window shows its claims, and a replacement links to its claim.
  - Every step is in the claim's history. Partners (distributors and dealers) never see a claim or its steps.

### Phase 6: allocation and sales-through
- Sending stock to a distributor checks each serial is in the company's stock and passed inspection.
- Each sale makes a sales-through record for the vendor the units came from (decision 6). The vendor's portal lists them.
- Staff see, per vendor and product, how the verified stock was allocated.
- **As built:**
  - **Sending verified stock:** built with phase 4. The company sends only units it holds, in stock or returned to it; a unit waiting for inspection, in quarantine or sent back to the vendor is refused, with the reason.
  - **The record** (`SalesThrough`): made in the company's dispatch, in the same transaction, for the units that came from a vendor (received on a purchase order). One record per dispatch, vendor, product and batch: the serials, the quantity, the vendor's orders they came on and the day they were sent. A packed sale is not yet sent: no record.
  - **What it never holds:** the buyer, its contacts, GSTIN or address, the customer, the price or the margin. The sale it was is kept for staff and never put in the vendor's reply.
  - **The vendor's portal** (`GET /portal/vendor/sales-through`, by the day sent, `from` / `to` as YYYY-MM-DD):
    - its own records only (partner scope `SalesThrough`: its vendor id), newest first;
    - where each unit is now: in the market (with a distributor or dealer), sold to an end customer (with the day), or back with the company;
    - its totals over all its units the company has sent on.
    - The units are read as the company for their status and sale date only.
    - A test checks the reply holds none of the buyer's name, GSTIN or phone, the customer's name or phone, the sale's number or id, the prices, and no buyer, customer, price, rate, amount, margin, transfer, owner, dealer or distributor field.
  - **Staff** (`GET /procure/vendors/:id/stock-flow`, needs `purchases.view` or `inventory.view`; the vendor's window, "Their goods, from the receipt to the customer"): per product, the units received, waiting for inspection, in quarantine, sent back, in the company's stock, with partners, and sold to end customers.
  - **By serial only:** goods without serial numbers are one stock figure per product with no vendor on it, so they have no sales-through.

### Phase 7: lifecycle and warranty
- One serial's timeline: listed by the vendor, order confirmed, dispatched, received, verified, inspected, allocated, sold, warranty, service.
- Vendor warranty months per vendor or quote line; a unit's vendor warranty end date; a warranty case shows whether the vendor's warranty still covers it.
- **As built:**
  - **The months:**
    - A vendor has `warrantyMonths` (0 to 120, blank or null for none), on the vendor form.
    - A quote line's months (the vendor's answer, phase 2) go onto the order line made when the quote is accepted.
    - Staff can set a line's months on both purchase-order forms; the vendor's months are the placeholder.
    - The order line's months win over the vendor's. A line's 0 means no warranty on that line.
  - **The end date** (`SerialUnit.vendorWarranty`: months, endsAt): set when the unit is received, from the goods receipt's date, inside the receipt's transaction. A unit received for inspection has it too. Goods without serial numbers have none. A unit the vendor sends back as a claim's replacement takes its end date from the replacement's receipt.
  - **A serial's life** (`backend/src/modules/procure/lifecycle.js`; `GET /partners/serials/:serial`, staff with `billing.view` or `warranty.view`):
    - `source`: the vendor, its order (number, date, when the vendor confirmed it), the vendor's dispatch that listed the serial (carrier, tracking number, day), the goods receipt (number, day, who received it), the batch, the inspection (state, reason, who) and the vendor's warranty (covered, ended or none).
    - Three steps worked out from the order and the dispatch (ordered, confirmed by the vendor, listed on the vendor's dispatch) are merged by time with the unit's own events: received, inspected, sent, sold, warranty, claims and replacements.
    - The steps are not stored as `SerialEvent`s, so a partner's view of the serial (`GET /portal/trade/serials/:serial`) never has them. A test checks the dealer's reply has no vendor name, carrier, tracking number, batch, order or receipt number.
    - The order and receipt link to Billing › Buying for staff with `purchases.view`.
  - **The Warranty & Service link:**
    - The staff view of a partner's warranty claim (`GET /partners/claims`), and the warranty desk's case (`GET /warranty/cases/:id`, found by the case's serial), have `vendorWarranty`: the vendor, covered / ended / none, the months, the end date, and whether it still ran on the day the claim or case was raised.
    - It is shown on the claim card and on the case's Product panel, so staff know to send the unit back to the vendor under its warranty.
    - Partners' claim views never have it (tested).
  - **Tests:** `backend/tests/procure-vendor-warranty.test.js` (3):
    - the months from a quote line, the vendor's months, a line's own months and 0, no months at all, null clearing the vendor's, and more than 120 refused;
    - the serial search's source and steps in time order, an inspected unit with no vendor list, and the dealer's view with none of it;
    - a claim and its warranty case, covered and then ended, and a case for a unit not bought on an order.
    - `procure-inspection.test.js` now expects the vendor steps before the receipt in the staff search.

### Phase 8: dashboards, reports, rules, hardening
- Vendor dashboard: requests waiting, orders, sales-through, claims, credit.
- Reports: vendor performance (lead time, on time, fill rate, damage rate), open orders, receipts, stock by serial, sales-through by vendor; the vendor's own reports.
- Rules: quote not answered, claim not settled, replacement pending, credit nearly used.
- Isolation and confidentiality tests for every new record, concurrency tests, a load test on this machine, an independent security review, and demo data.

## Not in this build
- E-way bills and e-invoice (IRN) need a GST service provider.
- Writing to the inventory software: it stays read only.
- Double-entry accounting: as before, balances come from bills, payments and notes.
