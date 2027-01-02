# Partner network: vendor, distributor and dealer portals — audit and plan

All eight phases are built: phase 1 (vendor logins and the vendor portal) in section 11, phases 2 to 8 (credit terms, the distributor and dealer portals, stock, serial numbers, warranty and claims, hardening) in section 12. This answers the "Vendor, Distributor & Dealer Portal" brief: MangoFlo extended into a supply chain where vendors, distributors and dealers log in to their own portal, invoices between partners are linked, stock is tracked by location and by serial number, credit is managed for every relationship, and warranties start by a policy. Audited on 30 December 2026 from the code (`backend/src`, `frontend/src`, `docs/`).

Names in this document are placeholders (Vendor A, Distributor A, Dealer 1), not the brief's examples.

## 1. In short

- **Nothing that works today changes.** The supplier flow (Vendors, Buying, Purchases, payments to vendors) and the Warranty & Service flow stay as they are. Everything new is added beside them and reuses them.
- **About a third of the brief exists, for the company's own staff:**
  - vendors with statements and payments, and purchase requests → orders → goods receipts → vendor bills;
  - customer credit limits, credit days, a credit check on invoicing, credit approvals and the Overdue payment rule;
  - warranty cases with W&S vendors, courier movements, charges and a daily overdue alert;
  - branch tagging, the audit log, MongoDB transactions, and the rules engine for notifications.
  - The inventory software (read only) already holds serial numbers with warranty dates.
- **What is missing:**
  - logins for outside partners, and isolation of each partner's data;
  - linked invoices between partners;
  - stock by location, and MangoFlo's own serial register;
  - warranty policies with a grace period;
  - credit terms for vendors and for distributor → dealer;
  - most of the 12 notifications.
- **Recommended shape:**
  - partners are kept inside your MangoFlo company, not as separate companies;
  - a separate portal area that blocks partner logins from every internal page and API by default;
  - a partner filter added to every database read, aggregates included;
  - every transaction that touches two partners written in one MongoDB transaction under one shared reference.
- **Eight phases, each usable on its own** (section 7). All eight are built (sections 11 and 12).
- **Decided on 30 December 2026:** warranty is 2 years from the Super Admin, starting by Option A; partners are kept inside the company; the warehouse keeps scanning serial numbers in the inventory software; the inventory software's stores are the company's own depots and branches (section 10).

## 2. What exists, against the brief

| Brief | What exists | Where | Gap |
|---|---|---|---|
| Vendor → Super Admin purchase | Vendors (GSTIN unique, opening balance), purchase requests → orders → goods receipts → the vendor's bill, payments against a bill or on account, vendor statement, Overdue tab | `modules/billing-plus/parties.js`, `purchases.js`, `modules/procure/service.js` | Vendors cannot log in. A vendor has no credit period, so each bill's due date is typed by hand. No purchase return document (stock moves already have a `purchase_return` kind) |
| Vendor notifications | None for suppliers. The rules engine has 11 rules, none about vendor bills or late orders | `modules/rules/catalog.js` | New order → vendor; bill coming due → Finance; late delivery → buyer |
| Distributors and dealers | Can only be entered as customers: billing customers with a credit limit and credit days | `models/crm.js` (Customer), `modules/billing-plus/model.js` (BillingProfile) | No partner type, no login, no own stock, no own sales, no link between a dealer and its distributor |
| Linked invoices | A sale is one invoice in the Super Admin's books | `services/billing.service.js` | The buyer's purchase record, a shared reference, and one payment moving both balances |
| Credit management | Customer credit limit (0 = none) and credit days (0 = company default); credit check when invoicing; approval request decided by `billing.approve`, valid for the day; Overdue payment rule | `billing-plus/model.js:155`, `billing-plus/index.js` (credit routes), `rules/catalog.js` (`overdue_payment`) | Terms for vendors and for distributor → dealer; advance payments; one payment spread over several invoices; reminders before the due date; restrictions on overdue accounts |
| Inventory | One stock figure per product for the whole company; each document's stock moves logged (kinds include `transfer`) | `models/crm.js` (Product.stock), `billing-plus/stock-sync.js`, `models/platform.js` (stock moves) | Stock per location (each warehouse, distributor and dealer); Reserved, Dispatched and In transit states |
| Serial numbers | **MangoFlo:** free text printed under an invoice line, nothing more. **Inventory software (read only):** a record per serial with supplier and customer warranty, status `NOT_STARTED`, inward invoice and current location; dispatch lines carry barcodes | `models/crm.js:304`, `modules/warehouse/` | A serial register in MangoFlo, with its history from vendor to customer |
| Warranty | Warranty check by serial reads the inventory software. Warranty cases hold the serial and purchase date, on-site or off-site handling, the W&S vendor, courier legs, charges and payments, and a daily overdue digest | `modules/warehouse/service.js`, `modules/serviceops/warranty.service.js` | Policies by brand, category and model; the grace period; automatic activation; claims raised by dealers |
| Access control | Tenant isolation on every query; roles with scope all / branch / team / own; branch tagging (guards find and count only) | `models/plugins.js`, `config/permissions.js` | A partner scope enforced on every read and write, aggregates included |
| Notifications | In-app notifications; the rules engine batches findings, links them and can ask for approval | `services/notification.service.js`, `modules/rules/` | The 12 notices in the brief, and notices shown in the portal |

## 3. Architecture decisions (recommended)

### 3.1 Partners inside your company

- **The partner record.** A `TradePartner` record has a kind: vendor, distributor or dealer. It is named "trade partner" because W&S vendors already use "partner" (`ServicePartner`).
- **It links to records that already exist:**
  - a vendor partner points to its existing Vendor;
  - a distributor or dealer points to a Customer, so the Super Admin's invoices, payments, credit and statements keep working unchanged.
- **Dealers and distributors.** Each dealer can be linked to the distributors allowed to supply it. A dealer with no distributor buys from the Super Admin directly.
- **Partner logins.** A partner login is a User with a `tradePartnerId`. As built, every partner login has one hidden role, "Partner portal", that holds no permission and never appears in Roles & features; what a login sees follows from its partner's kind (vendor, distributor, dealer), not from a role.
- **No self sign-up.** The Super Admin invites each partner's people, and sign-up stays closed.

Why not a MangoFlo company per partner:
- the Super Admin's overview and the linked invoices would have to cross companies, which tenant isolation exists to prevent;
- payments and stock would no longer fit in one transaction;
- every module would need cross-company reads.

### 3.2 Isolation enforced on the server, in three layers

1. **Routes.** A partner login works only on `/portal/*`. One middleware placed before every module router refuses it everywhere else, so a new internal page is closed to partners from the day it is added.
2. **Queries.** A partner guard on every collection adds the caller's partner to the filter. It covers find, findOne, count, distinct, update, delete and aggregate (a `$match` right after the tenant's), and refuses saves and bulk writes the model does not allow. A collection with no partner rule is refused outright, so a new collection is closed to partners until someone decides what of it they see. That is stricter than the branch plugin, which guards find and count only. As built: the guard is in `models/plugins.js` (`tenantPlugin`), and the rules per collection are in `modules/partners/scopes.js`.
3. **Fields.** Each portal reply is built from an allow-list per partner kind. A vendor sees its own prices, never margins, customers or other vendors' prices.

Every restriction in the brief gets a test, for example:
- Vendor A cannot open Vendor B's bill;
- Distributor A cannot see Distributor B;
- a distributor cannot see its dealer's direct purchases from the Super Admin.

### 3.3 Linked transactions

- **One shared reference.** A `TradeTransfer` is the shared reference, with a unique key.
- **Both sides together.** The seller's sales invoice and the buyer's purchase record are created in one MongoDB transaction, under that reference.
- **The Super Admin's side stays as it is.** When the Super Admin sells, the seller's side is the existing invoice, so books, GST and reports don't change.
- **One payment, two balances.** A payment is recorded once against the transfer. It lowers the seller's receivable and the buyer's payable together.
- **No duplicates.** A unique index stops a second invoice, stock move or payment for the same transfer.

### 3.4 Stock by location

- **Locations.** A `StockLocation` is one of the Super Admin's warehouses (or branches), a distributor or a dealer.
- **Stock per location.** Stock is held per product per location.
- **Stock states.** Stock moves Available → Reserved → Dispatched → In transit → Received → Available at the destination.
- **Current pages stay the same.** `Product.stock` remains the Super Admin's own total.

### 3.5 Serial register

- **One record per unit.** A `SerialUnit` is made for each serialised unit, holding its owner, location, status and warranty dates.
- **A history that only grows.** A `SerialEvent` history is never edited, only added to.
- **Search.** Searching one serial shows the vendor, the purchase invoice and cost, the current owner, the distributor and dealer, the sales invoices, the customer, the warranty, and past claims and repairs.
- **Non-serialised goods.** Items such as cables are tracked by batch and quantity.
- **Where a unit comes from.** Its origin is either MangoFlo's own goods receipt or read from the inventory software (decision 3).

### 3.6 Warranty policy

- **Which policy applies.** A `WarrantyPolicy` is looked up by product model, then category, then brand, then the company default.
- **Defaults.** 24 months of warranty (confirmed), a 4-month dealer grace period, and the start rule from decision 1.
- **A daily job:**
  - starts the warranties whose grace period has ended (Option A);
  - warns dealers before a grace period ends;
  - tells them when a warranty was started automatically.
- **Replacements** follow their own setting: the rest of the original warranty, or a fresh period.

### 3.7 Credit terms for every relationship

- **One record per relationship.** `CreditTerms` holds the period (default 30 days, and never more than 30: CHANNEL_NETWORK_PLAN phase G1), the limit and an "overdue blocks new credit" switch. It covers:
  - the Super Admin and a vendor;
  - the Super Admin and a distributor or dealer;
  - a distributor and a dealer.
- **Built on what exists.** It extends the customer credit profile, credit check and approval request. An override needs the approve permission and is written to the audit log.
- **Vendor due dates.** A vendor bill's due date becomes the bill date plus the vendor's period, filled in for you and still editable.

### 3.8 Notifications

- **The engine.** All 12 notices run through the existing rules engine: each switched on and off by the Super Admin, batched and linked to the record.
- **Partners.** Partners see theirs in the portal.
- **Email or WhatsApp.** These are sent only when that channel is set up, never shown as sent when it isn't.

## 4. New collections

| Collection | Holds |
|---|---|
| `TradePartner` | Kind, the linked Vendor or Customer, status, contacts |
| `TradeLink` | Which distributors may supply which dealer |
| `CreditTerms` | Seller, buyer, period, limit, overdue rule |
| `StockLocation`, `StockBalance` | Places stock is kept, and the quantity of each product there |
| `TradeTransfer` | The shared reference of a linked sale and purchase, with its state |
| `TradeBill` | The buyer's purchase record for a transfer (distributor or dealer side) |
| `TradePayment` | A payment on a transfer, spread over its bills |
| `Shipment` | Courier, docket, challan, dispatch and delivery dates |
| `SerialUnit`, `SerialEvent`, `Batch` | Serial register, its history, non-serialised batches |
| `WarrantyPolicy` | Months, grace period and start rule by model, category or brand |
| `ReturnNote` | Sales returns and purchase returns between partners |

Partner logins use the existing `User` (with `tradePartnerId`) and the existing role system with three new roles.

## 5. The portals, built from what exists

**Vendor portal:**

| Module | Comes from |
|---|---|
| Dashboard | Purchases, payments to the vendor, outstanding and overdue amounts |
| Purchase orders | Purchase orders for this vendor |
| Invoices, payment history, ledger | Purchases, payments to vendors, the vendor ledger (first called the statement) |
| Outstanding, credit | The vendor balance, `CreditTerms` |
| Product tracking | Its own serials, only up to "received by the Super Admin", plus their warranty status, unless the Super Admin allows more |
| Purchase returns, documents | `ReturnNote`; purchase PDF and payment receipt |

**Distributor portal:**
- **Own purchases and payables:** purchases from the Super Admin, purchase requests, inventory with serials, payables, payments, ledger.
- **Selling to its dealers:** its dealers, their orders, sales invoices, receivables, dealer credit limits, returns, shipments, warranty status and reports.
- **What it sees of a dealer:** only the dealer's dealings with this distributor.

**Dealer portal:**
- **Buying:** purchases from each supplier, with the distributor and the Super Admin as separate ledgers; purchase orders; inventory and serial scanning; outstanding payments; the product catalogue; shipments.
- **Selling:** retail billing, end customers, warranty activation and claims, sales returns, notifications and reports.

## 6. The 12 notifications

| Notice | To | Built on |
|---|---|---|
| New purchase order | Vendor | The purchase order being created |
| Vendor bill coming due | Finance | New rule: bills due in the next few days |
| Late vendor delivery | Buyer | New rule: orders past their expected date (orders already store it) |
| Payment received | The partner paid | The transfer payment |
| Credit limit exceeded | Super Admin | The credit check |
| Dealer payment overdue | Distributor or Super Admin | The Overdue payment rule, extended to partner bills |
| Low stock | Owner of that stock | The Low stock rule, extended to stock per location |
| Shipment dispatched | Receiving partner | The shipment |
| Grace period ending | Dealer | The warranty job |
| Warranty started automatically | Dealer | The warranty job |
| New warranty claim | Responsible service team | The claim |
| Repair delayed | Warranty desk | The existing overdue digest, extended to claims |

## 7. Phases

| Phase | What | Usable result | Needs |
|---|---|---|---|
| 1. Partner logins and the vendor portal (**built**) | `TradePartner`, invites, the hidden portal role, `/portal` with route and query isolation; vendor dashboard, orders, invoices, payments, outstanding, statement and documents; the "new order", "bill coming due" and "late delivery" notices | A vendor logs in and sees only its own business; Finance and buyers get the two reminders | Decision 2 (decided) |
| 2. Credit terms everywhere (**built**) | Vendor credit period fills in due dates; limits for every relationship; advance payments; one payment spread over several invoices; reminders before and after the due date; overdue restriction; audited override | Credit works the same for vendors, distributors and dealers | 1 |
| 3. Stock by location and linked transfers (**built**) | Locations; Super Admin → distributor and Super Admin → dealer transfers with stock states; linked invoice and purchase record; receivables, payables and partner statements; shipments; "dispatched" and "payment received" notices | A sale to a distributor appears in both sets of books at once | 1, 2 |
| 4. Distributor and dealer portals (**built**) | Distributor → dealer sales (linked the same way), dealer orders, purchase requests to the Super Admin, returns, dealer retail billing and end customers, reports, low stock per owner | The full chain runs in MangoFlo | 3 |
| 5. Serial numbers and traceability (**built**) | Serial register and history, scanning on receipt, transfer and sale, batches for cables, one-serial search, restricted partner views | One search shows a unit's whole life | 3, decisions 3 and 4 |
| 6. Warranty policies and activation (**built**) | Policy lookup, grace period, the daily activation job, its notices, replacement policy | Warranties start by the rule, not by hand | 5, decision 1 |
| 7. Warranty claims from dealers (**built**) | Scan, eligibility check, claim, distributor or Super Admin, then the existing warranty desk and W&S vendors, then back to the dealer and customer | Claims flow through the existing service system | 6 |
| 8. Hardening (**built**) | Isolation tests for every pair of roles, a load test on this machine, a security review, analytics per partner | Ready for outside partners | All |

## 8. Not recommended now

- **A separate database or app per partner** (see 3.1).
- **Writing to the inventory software.** It stays read only.
- **Double-entry accounting.** As decided before, there is no general ledger. Partner statements are built from invoices and payments, like the customer and vendor statements today.
- **E-way bills and e-invoice (IRN).** These need a GST service provider. Later.
- **Partner self sign-up.** The Super Admin invites partners.

## 9. Rules every phase keeps

- The current supplier and Warranty & Service workflows keep working, and existing records are never rewritten to fit the new model.
- No test data goes into the live database. Demo data uses invented names.
- The inventory software is only read.
- Every access restriction is enforced in the API and the database query, and has a test.
- Money and stock that touch two partners are written in one MongoDB transaction.
- Nothing is reported as sent, paid or delivered unless it was.

## 10. Decisions

1. **When the warranty starts. Decided (30 December 2026): Option A.** Length: 2 years from the Super Admin.
   - **Option A (chosen):** at the end-customer sale, or 4 months after the dealer receives the product, whichever comes first.
   - **Option B:** only at the end-customer sale, however long the dealer holds it.
2. **How partners are set up. Decided (30 December 2026): inside the company.**
   - **Chosen:** inside your MangoFlo company, as trade partners with their own logins (3.1).
   - **The alternative:** each partner as a separate MangoFlo company. It separates them more strongly, but it is much more work, and the Super Admin's overview and the linked invoices would have to cross companies.
3. **Where your warehouse scans serial numbers. Decided (30 December 2026): (a), keep the inventory software.** Scans by distributors and dealers are made in MangoFlo.
   - **(a) (chosen):** the warehouse keeps scanning in the inventory software. As built, MangoFlo does not copy those scans: a unit's MangoFlo history starts when staff send it to a partner (the serials are typed or scanned on the send-stock form), and the serial search shows the inventory software's record of it beside that history, read only, looked up at the time of the search.
   - **(b):** scan in MangoFlo from now on.
4. **The inventory software's warehouse accounts ("stores"). Decided (30 December 2026): your own depots and branches.** None of their dispatches becomes partner stock, and nothing from those stores shows in a partner's portal.

## 11. Phase 1 as built (30 December 2026)

**Giving a vendor a login (staff side).** Billing → Vendors → open a vendor → **Partner portal**.
- Anyone who sees vendors sees who at that vendor has a login, and when they last signed in.
- Only the Super Admin gives a login. They enter a name and an email; the person gets an invitation email and sets their own password. Without email set up, the Super Admin gets the invitation link to pass on (outside production only).
- The Super Admin can also send an invitation again, switch one login off, or switch the whole vendor's portal off. Each of these signs the logins out at once.
- Portal logins are not staff. They are not listed in Team, in people pickers or in Roles & features, they do not take a user seat, and the rules engine never tells them anything.
- API: `GET/PATCH /partners/vendor/:vendorId`, `POST /partners/vendor/:vendorId/logins`, `PATCH /partners/vendor/:vendorId/logins/:userId`, `POST /partners/vendor/:vendorId/logins/:userId/invite`.

**What the vendor sees (`/portal`).** Each page is read-only. (Since section 13, the vendor also accepts, declines and dispatches orders.)
- **Overview:** what is due to them, what is overdue, open orders, what has been paid, and the latest orders and bills.
- **Orders:** each purchase order with its lines, what has arrived (goods receipts with their challan numbers) and the bills made from it.
- **Bills:** each bill with its lines, totals, payments, balance and a PDF. The PDF is the company's copy, with the company's own notes left out.
- **Payments:** each payment made to them, with its mode, reference and the bill it was against.
- **Ledger** (named Statement in the first build): the account as a paper, for a financial year, a month, From and To, or all time, with its opening and closing balance and a running balance. It can be printed or saved as a PDF, and read month by month.
- **Account:** their name, phone and password.
- **Notifications:** the bell in the portal.

What the vendor never sees:
- the company's notes, attachments, bank accounts, purchase requests, or who did what;
- any other vendor, customer, product or price list.
- API: `GET /portal/me`, `PATCH /portal/me`, and under `/portal/vendor/`: `summary`, `orders`, `orders/:id`, `bills`, `bills/:id`, `bills/:id/pdf`, `payments`, `statement`.
- Added later: `statement/sheet` and `statement/pdf` (the ledger paper), `orders/:id/shipments/:shipmentId/invoice` and its `pdf` (the vendor's own tax invoice), and `invoice-details`. See [VENDOR_SCM_PLAN.md](VENDOR_SCM_PLAN.md).

**How it is kept apart.**
1. **Routes** (`routes/index.js`): a portal login reaches only `/portal/*`, its own account (`/auth/me`, `change-password`, `sessions`, `logout-all`) and `/notifications`. Every other route answers 403. A staff login gets 403 on `/portal`.
2. **Database** (`models/plugins.js`, `modules/partners/scopes.js`): in a portal request every query is held to the vendor's own records: its Vendor, purchase orders, goods receipts, bills and payments, plus the login's own User, sessions and notifications. Any other collection is refused, reads and writes alike.
3. **Fields** (`modules/partners/service.js`): each portal reply lists its fields one by one.
4. **Sign-in** (`middleware/auth.js`): a portal login carries no permission at all. Its partner must be active; a portal login whose vendor is switched off cannot sign in.
5. **Realtime** (`realtime/socket.js`): a portal login joins only its own room, never the company's.

**Notices.**
- **New purchase order:** when a purchase order is saved, the vendor's active portal logins are told in the portal ("New purchase order PO/…").
- **Supplier bill due** (rule `vendor_bill_due`): a bill unpaid that falls due within the days set (7 by default, at most 30) or is already overdue. The people who pay vendors are told at that first step, then 7, 3 and 1 day before the due date (the steps below the one set), on the due date, and every week while it is overdue, each step once per bill (calendar days in India time).
- **Late purchase order** (rule `late_purchase_order`): an open order whose goods have not all arrived the days set (1 by default) after its expected date. Its maker and the buyers are told, once a week per order.
- Both rules start switched off, like every rule. A Super Admin switches them on under Mango → Rules.

**Tests.** `backend/tests/partners.test.js` covers:
- Vendor A against Vendor B, on every portal page and the PDF;
- the route gate, both ways;
- the database guard, by querying as a partner directly;
- that portal logins are hidden from staff lists;
- invites, and switching a login or a vendor off;
- the new-order notice;
- both rules.

**Not in phase 1.**
- Vendors cannot yet send anything: no order confirmation, no dispatch note, no bill upload.
- No distributor or dealer portal (phase 4).
- No credit period per vendor (phase 2), so a bill's due date is still typed by hand.

(The distributor and dealer portals and vendor credit periods came in phases 2 to 8, section 12. Order confirmation and dispatch notes came in section 13; vendors still cannot upload bills.)

## 12. Phases 2 to 8 as built (30 December 2026)

Everything here is new; the supplier flow, invoices, payments, the Warranty & Service desk and the inventory software work as before.

**Phase 2: credit terms.** In Billing:
- **Vendors:** a vendor has credit days and a credit limit (none of its own: the company's default, a Billing setting). An order on credit or a bill past the limit is refused (VENDOR_SCM_PLAN decision 4). A new bill's due date is filled in from the vendor's credit days until it is typed over.
- **One payment over several documents:** Customers → **Receive** and Vendors → **Pay** take one amount and spread it over the open invoices or bills, oldest due first or the ones ticked, and show the split first. What is left stays on account as an advance. Each spread is one audited entry. API: `POST /billing/customers/:id/receive`, `POST /billing/vendors/:id/pay`.
- **Overdue invoices:** a customer's credit terms can block new invoices while one is overdue, follow the organization's setting, or never block. Going past the limit still needs an approver, as before, and is audited.

**Who is in the network (staff, Billing → Partners).** The tab shows to anyone with customers, billing or warranty access; each view inside checks its own permission.
- **Network:** distributors and dealers are made from existing customers. Each partner shows its figures (what it owes, what it is owed, its stock, its sales), its logins and its links. A link joins a dealer to a distributor, with the credit days and limit the distributor gives that dealer.
- **Only the Super Admin** adds or switches off a partner, gives, re-sends or switches off a login, links a dealer, and sets warranty rules. Everyone else sees these and cannot change them.
- API: `/partners/network` (list, add, one partner, switch), `/partners/network/:id/logins…`, `/partners/candidates`, `/partners/choices`, `/partners/links`.
- **Vendors in the same list:** the Kind filter has a **Vendors** choice, and **All** shows the vendors with portal access below the distributors and dealers. Each vendor row shows its logins (how many are on, last sign-in), what the company bought from it, what is still owed and overdue, what was paid and its open purchase orders. A click opens the vendor's own window, where the Super Admin gives and switches off logins. It needs `vendors.view`. API: `GET /partners/vendors` (read only, optional `q` to search by name).

**Phase 3: stock sent to partners.** Partners → **Send stock** makes one sale from the company to a distributor or dealer. In one MongoDB transaction it writes the company's invoice and the partner's purchase, with the same number.
- The sale is packed, then dispatched (courier, docket, challan, vehicle, expected date), then received by the partner. Each step tells the other side.
- Serial numbers are typed or scanned per line, with a batch number for goods like cable. A serial already out with a partner, or on another packed sale, is refused.
- Credit: the company's invoice goes through the same credit check as any invoice. Past the partner's limit, or while it has an overdue invoice under a blocking rule, it needs an approver, as before (audited).
- Staff also see the partners' orders (decline, or send stock from them) and returns (accept, which credits the partner, or decline).
- API: `/partners/transfers` (list, send, one, `dispatch`, `cancel`), `/partners/orders…/decline`, `/partners/returns…/decide`.

**Phase 4: the distributor and dealer portals (`/portal`).** A partner login sees six pages, each its own business only:
- **Overview:** what it owes and is owed, overdue amounts, the credit the company gives it, stock, shipments on the way, orders, returns and claims waiting, latest buys and sales, and a report by month with best sellers.
- **Buying:** purchases (receive a shipment, scanning its serials to check them; a wrong scan is shown and nothing is received), orders to a supplier, returns, and the company's bills with PDFs. Each sale the company made to it opens as the company's invoice, with the company as the seller: **View invoice** on the purchase, **Invoice** on a bill. A dealer orders from the company or its distributor.
- **Stock:** what it holds, free and on the way, with a low-stock level it sets per product; its units by serial; the catalogue it can order from.
- **Selling:** a distributor bills its own dealers, only from its own stock. A bill past the credit it gave that dealer is refused with the reason; it goes through only if the distributor ticks the override and gives a reason, which is kept on the bill. The distributor dispatches, sees its dealers' orders and returns, and sets each dealer's credit days and limit. A dealer bills end customers (retail bills, with serials) and keeps its customer list.
- **Money:** balances each way, a ledger with each supplier or dealer (a paper to print or save as a PDF, for a financial year, a month, From and To or all time, and month by month), and payments. A distributor records what its dealers pay, against the bills it chooses.
- **Warranty:** look up a serial it has held, raise a claim, follow its claims; a distributor also decides its dealers' claims.
- A distributor never sees its dealers' purchases from the company or their retail customers, and a dealer never sees the distributor's other dealers.
- API: under `/portal/trade/`: `summary`, `reports`, `purchases`, `transfers/:id` (`receive`), `bills` (`:id/pdf`), `suppliers`, `catalog`, `orders` (create, `cancel`, `decline`), `returns` (create, `decide`), `stock` (`:productId` low level), `units`, `dealers`, `sales` (create, `dispatch`, `cancel`), `retail`, `customers`, `payments`, `statement`, `serials/:serial`, `claims` (create, `forward`, `reject`).

**Invoice copy and ledger paper (added to phase 4).**
- **The company's invoice copy:** when the company sells to a distributor or a dealer, the partner opens, prints and saves the same supplier-format invoice the company made, inside its portal (Buying → Purchases → **View invoice**, or Buying → Company bills → **Invoice**). The company is the seller and the partner is under **Billed to**. It is always in the supplier format, whatever template the company chose for its own invoices. Another partner's sale, a cancelled sale and a sale between two partners are not found. The company's staff see the same copy as **Partner's copy** on a sale in Partners → Stock sent. A distributor's own sales to its dealers do not have this invoice copy yet.
- **Ledgers:** a distributor's or a dealer's account with the company, or with one partner it trades with (a distributor with a dealer, a dealer with its distributor), is a ledger paper in the portal's Money → Ledger, in the tally layout, with Print and Download PDF. Partners → Monthly ledger has a **Ledger** and a **Financial year** button on each line, for distributors, dealers and vendors.
- Routes: `/portal/trade/transfers/:id/invoice` and `/pdf`, `/portal/trade/bills/:id/invoice`, `/portal/trade/ledger/sheet` and `/pdf`, `/partners/transfers/:id/invoice` and `/pdf`. Each is in [API_DOCUMENTATION.md](API_DOCUMENTATION.md).

**Phase 5: serial numbers.** MangoFlo keeps its own register of each unit sent to a partner: its owner, its state (in stock, on the way, sold, with service, replaced, returned) and every event (sent, received, sold, returned, claimed, replaced).
- Staff search a serial (Partners → Serials) and see its whole life: the sales it moved on, the retail bill, the claims, and the inventory software's record of it (read only, decision 3).
- A partner sees only the part of a unit's history while it held it.

**Phase 6: warranty rules.** The Super Admin sets warranty rules (Partners → Warranty): one default (2 years, 4 months' grace, Option A), and others by brand, category or product.
- A rule sets the length, the grace period, when the warranty starts, and whether a replacement gets the remaining period or a fresh one.
- A unit takes the rule in force when it reaches the partner. Its warranty starts at the retail sale or when the grace period ends, whichever comes first.
- A job every 6 hours (`partners.warranty`) starts the warranty of unsold units whose grace period has ended, once each.

**Phase 7: warranty claims.** A dealer raises a claim on a unit it sold or holds. Its distributor passes it on or rejects it. A dealer with no distributor sends it straight to the company. The company's warranty desk accepts it into a normal Warranty & Service case, then resolves it by repair or replacement; a replacement unit takes over the old one's warranty by the rule. Each step is in the claim's history and both sides see it.

**Notices.** Four rules, off until a Super Admin switches them on under Mango → Rules:
- **Partner bill due:** a partner's bill falls due soon or is overdue. Its logins are told at the first reminder set on the rule (7 days before the due date by default, at most 30), then 7, 3 and 1 day before, on the due date, and every week while it is overdue, each step once per bill; for a distributor's bill to its dealer, both sides are told. A bill with nothing left to pay is never reminded.
- **Low stock at a partner:** a partner's free stock is at or below the level it set. Its logins are told, and so are the staff who send stock.
- **Unsold stock: warranty about to start:** a dealer's units whose grace period ends soon.
- **Warranty claim waiting:** a claim not moved on for the days set. Whoever has to decide it is told.
- As they happen, sales, dispatches, cancellations, orders, returns, payments and claims tell the partner on the other side in its portal. When stock the company sent arrives, the staff member who sent it is told.

**Phase 8: hardening.**
- **Isolation:** the partner guard (`modules/partners/scopes.js`) holds every query of a portal request to that partner's records, by collection, for distributors and dealers as for vendors; anything else is refused. Staff routes refuse portal logins and the portal refuses staff, both ways.
- **Staff permissions for decisions:** accepting a company return (a credit note) needs billing edit and create; accepting a claim (a warranty case) needs warranty edit and create; rejecting and closing a claim need warranty edit.
- **Tests:** `backend/tests/partners-network.test.js` (15 tests) covers:
  - credit days, the overdue rule and spread payments;
  - sending, receiving with a serial scan, dealer sales within stock and credit, and the override;
  - retail bills and the grace job;
  - payments, statements, returns and claims;
  - serial history per side;
  - isolation for every pair of logins, page by page and by querying the database directly as a partner;
  - the four rules;
  - Super Admin-only changes.
- **Security review** (an independent read of the partner module, 30 December 2026). It found six problems, all fixed:
  1. The same request sent several times at once (a double click, a retry) could receive, dispatch or cancel a shipment more than once, creating stock that does not exist. Now each record moves from the state it was read in, inside its transaction, so only the first request gets through; the others are told to refresh. No stock figure can go below zero.
  2. Returns could be asked for, accepted and credited more than once in the same way. Now returns of one sale are taken one at a time, an accepted return is checked again against what is left of the sale, and the company issues one credit note per return.
  3. Two sales at once could take the same stock, the same serial number, or credit past the dealer's limit. Now stock is taken in one checked update, a packed sale holds its serial numbers until it is dispatched or cancelled, and sales to one dealer run one after the other for the credit check.
  4. A dealer could date a retail bill ahead and so push a warranty out. Now a bill is not dated more than a day ahead, and a warranty never starts before the dealer had the unit nor after today.
  5. A distributor could see its dealer's end customer (name and phone) on a claim. Now only the dealer that raised it and staff see them.
  6. Two staff actions needed less than the action they cause. Accepting a company return now needs the right to make credit notes, and accepting a claim needs the right to open a warranty case.
  - In addition, the partner guard now refuses any portal update that would change whose a record is (seller, buyer, owner and the like), as `save()` already did.
  - `backend/tests/partners-concurrency.test.js` (11 tests) sends each of these requests several times at once and checks that exactly one goes through.
- **Load test** (this machine, in-memory database with the demo data): `npm run load -- --portal distributor|dealer|vendor` reads that portal's pages. At 5 requests a second for 20 s, each of the three portals and the staff partner pages answered all 100 requests: p99 between 49 and 62 ms, slowest single answer 102 ms.
- **Demo data:** besides `vendor@demo.local`, the demo company has `distributor@demo.local` and `dealer@demo.local` (the demo password), linked, with a warranty rule, stock sent, a dealer sale, a retail bill, an order and a claim. Their names are the demo customers' sample names.

**Not built.**
- MangoFlo does not import the warehouse's scans from the inventory software (decision 3 (a)). The serials are entered when stock is sent to a partner.
- No e-way bills or e-invoice (IRN) for partner sales (section 8).
- Partners cannot sign themselves up (section 8).

## 13. Purchase orders sent to vendors (30 December 2026)

The Super Admin orders from a vendor directly, the vendor answers in its portal and reports each dispatch, and the order is paid on credit, in advance or on delivery.

**Staff (Billing → Buying → Orders).**
- **New purchase order** (needs `purchases.create`, and only the Super Admin sees the button):
  - pick the vendor and add products from the catalogue (the price is filled in from the product's purchase price);
  - choose how it is paid: **On credit** (pay later: the days to pay, filled in from the vendor's credit days) or **Full payment**, in **Advance** (in full before dispatch) or **On delivery**. Two contacts can share a name, so the picker shows the company too; a vendor's own window has a **Purchase order** button that opens this form with it chosen;
  - add a wanted-by date and a note, then **Send to vendor**.
  - Orders made from purchase requests work as before and take the same payment choice.
- Each order shows the vendor's answer (**Waiting for vendor to approve**, **Approved by vendor** with the date and who approved, **Vendor declined** with its reason, **Dispatched**) and each dispatch with its transport, tracking number and dates.
- **Payment** on each order shows the terms, the due date, what is paid and what is still owed, and whether it is not due yet, due or overdue.
  - **Pay** (needs `purchases.edit`) records a payment against the order. It pays the order's bills, oldest first; any rest is held on the order as an advance.
  - When the bill is recorded, the advance pays it; a payment larger than the bill is split, so the totals stay the same.
  - The bill's due date is the bill date for advance and on-delivery orders, and the bill date plus the order's credit days for credit orders.
- API: `POST /procure/orders` (now with `terms` and `creditDays`), `POST /procure/orders/:id/pay`.

**Vendor (portal → Orders).**
- The overview's **Open orders** tile counts the orders waiting for its answer.
- The list shows each order's answer and how it is paid.
- A new order offers **Approve order** or **Decline** (a reason is required). The answer is given once: an approved order's price and terms cannot be changed by the vendor (the company makes a new order), and an order the company has cancelled cannot be approved. The company's note to the vendor shows on the order. Declining cancels the order and frees its purchase requests, so they can be ordered from another vendor. Nothing can be declined once goods have arrived.
- After approving, **Mark dispatched** records the transport or courier, tracking or LR number, dispatch date (not in the future), expected delivery and a note. An order can come in several dispatches (up to 50).
- **Payment** shows the terms, the due date, what is billed, paid and still to pay, and any advance held on the order.
- A dispatch tells the company's buyers (`purchases.view`) in the bell and refreshes their Buying page; the vendor's approval or refusal tells the Super Admin, the logins with `purchases.edit` and whoever made the order, each only if they may see the order (VENDOR_SCM_PLAN.md, phase 1b). Cancelling an order tells the vendor.
- API: `POST /portal/vendor/orders/:id/accept`, `/decline` (`reason`), `/dispatch` (`carrier`, `trackingNo`, `dispatchedOn`, `expectedOn`, `note`).

**Safety.** Each answer is one conditional update on an order of the vendor's own. Two clicks, or two logins at once, cannot both accept, or accept and decline. The partner guard holds a vendor's updates to its own orders, and refuses any change of whose order it is.

**Tests.** `backend/tests/procure-vendor-orders.test.js` (4 tests) covers:
- an advance order: two accepts at once (one wins), payment, dispatch, the advance split over two bills, the ledger closing at zero, and stock;
- a credit order: the due date, overdue, then paid;
- on delivery, and declining (the reason is checked, the requests are freed);
- orders made before this read as waiting, and a cancel tells the vendor.

**Not built.** The vendor cannot change prices or quantities on an order, or upload its bill. The company still records the goods receipt and the bill.
