# Channel network, payment proof and customer CRM: plan and progress

This plan covers three briefs, all received on 30 December 2026:
- **"MangoFlo – Complete Enterprise Vendor & Channel Partner Management System"**, the corrected hierarchy.
- **"MangoFlo – End Customer CRM & Communication Management"**.
- **Three requests from the owner:**
  - the Super Admin dashboard shows the network and customer figures;
  - every payment carries uploaded proof, and its transaction ID is checked for being real or fake;
  - a distributor adds its own dealers without the Super Admin.

It builds on the partner network ([PARTNER_NETWORK_PLAN.md](PARTNER_NETWORK_PLAN.md)) and the vendor supply chain ([VENDOR_SCM_PLAN.md](VENDOR_SCM_PLAN.md)). It reuses Billing, CRM, Inventory, Warranty & Service and Communications instead of rebuilding them, as the brief asks.

The names in the briefs are examples only: Leo Pvt. Ltd., Parthi Distributor, Mani Dealer and Ramesh Kumar. Demo data uses invented names.

## Progress

| Phase | What | State |
|---|---|---|
| 0 | Vendor requests for quotation, vendor credit account, dispatch documents with serials (VENDOR_SCM_PLAN phases 1–3) | built and committed |
| A | Corrected hierarchy: one distributor per dealer, reassignment by the Super Admin only, a distributor adds its own dealers, the dealer sees only its two suppliers | built and committed |
| B | Payment proof and transaction checks on every payment | not started |
| C | Customer CRM: one customer list across the network, groups, SMS / WhatsApp / email campaigns, follow-ups, announcements, festivals and invitations, templates, schedules, replies, history, analytics, preferences, channel set-up | not started |
| D | Super Admin dashboard: network and customer figures | not started |
| E | Goods receipt with inspection, shortage and damage claims, sales-through for vendors, a serial's whole life (VENDOR_SCM_PLAN phases 4–7) | not started |
| F | Partner Rewards: points rules, campaigns, ledger, tiers, gifts and redemptions, direct gifts, coupons, sales targets | not started |
| G | Finance: every credit relationship on one page, credit increase requests by distributors and dealers, receivables, payables, aging, finance dashboard, action centre | not started |
| H | Price lists by partner type, quantity slabs and campaign; a distributor's own dealer prices; downstream sales monitoring; the reports centre; warehouses with racks, transfers and stock audits | not started |
| I | End-customer pages, partner staff roles, conversations between allowed parties, two-factor sign-in, the 4-month warranty rule option | not started |

## What exists, against the corrected brief

| Brief | Exists | Gap |
|---|---|---|
| 1.1 One distributor per dealer | `TradeLink` lets a dealer be linked to several distributors | Built in phase A |
| 1.2 Privacy | The partner guard holds every portal query to the partner's own records; a dealer never sees its distributor's other dealers | Built in phase A (the supplier list, the add-dealer answers) |
| 7.4 / 8.2 Dealer registration | Only the Super Admin adds partners | Built in phase A |
| 3 Vendors | Vendors with logins, credit account, quotes, orders, dispatch with serials, payments | PAN, bank, brands, documents and status on the vendor; the detail tabs |
| 4 Purchasing | Requests → quotes → orders → dispatch → receipt → bill | Lifecycle page |
| 5 Warehouse | One company stock figure; partner stock by owner | Inspection on receipt, quarantine, warehouses with racks, transfers between warehouses, stock audits |
| 6 Products | Catalogue, price list file, serial register from the first partner sale | Specs, images, barcode, reorder level, reward points; price lists by partner type and slab |
| 9 Sales | Company → distributor / dealer sales, distributor → dealer, dealer → customer, all linked; dispatch and receipt with serial scans | Downstream monitoring page; vendor sales-through |
| 10 Finance | Credit per relationship, statements, spread payments, advances, vendor notes | One page of every credit account; increase requests from distributors and dealers; aging; finance dashboard |
| 11 Returns | Returns between partners, warranty claims | Shortage and damage claims, replacement register |
| 12 Warranty | Policies by model / category / brand, grace period, daily start job, claims | The brief's rule: start 4 months after the dealer's purchase, not moved by the retail sale |
| 13 Rewards | — | All of it |
| 14–16 Portals | Vendor, distributor and dealer portals | Rewards, coupons, gifts, targets, credit requests, add dealer |
| 17 End customers | Public service report page | Warranty check, product registration, service request and tracking |
| 18 Reports | Billing, staff, partner reports | The 20 network reports in one place |
| 19 Notifications | Rules engine, portal notices | The brief's 14 events |
| 20 Security | Roles, sessions, login history, audit log, encryption of secrets | Partner staff roles, two-factor sign-in |
| Customer CRM | Customers, WhatsApp inbox and bulk campaigns, email, birthday wishes | Network-wide customer list, consent, SMS, multi-channel campaigns, RSVP, enquiries, follow-ups, analytics |
| Payment proof | Payments record mode and reference | Proof files, reference checks, statement matching, verification queue |

## Decisions taken for this build

1. **A dealer has at most one active distributor.** A database index enforces this, not only the code. The dealer's past links stay on record with who ended them, when and why. Old bills, payments and claims stay with the old distributor; nothing moves to the new one.
2. **A distributor adds dealers itself** (the owner's request). The flow:
   - **A new dealer** is created at once, assigned to that distributor, and its first login invited.
   - **An existing dealer with no distributor** is sent a request, which the dealer accepts in its portal.
   - **A dealer that already has a distributor** gets a plain "can't be added" reply that never names the other distributor.
   - The Super Admin is told of every registration and can switch a dealer off. Moving a dealer to another distributor stays with the Super Admin.
3. **What a payment check can and cannot prove.** MangoFlo cannot ask a bank whether a UPI or NEFT reference is genuine: that needs a bank or account-aggregator integration the company does not have. What MangoFlo checks:
   - **(a) Reference format:** the reference matches the mode, for example a 12-digit UPI or IMPS reference, a 16–22 character NEFT or RTGS UTR, or a 6-digit cheque number.
   - **(b) Reuse:** the same reference is refused anywhere else in the company.
   - **(c) Reused screenshots:** the same proof file reused on another payment is flagged.
   - **(d) Razorpay:** payment IDs are looked up live and must be captured, with the same amount.
   - **(e) Bank statement:** matching an uploaded statement marks payments found in it, and lists payments that are not there.
   - **(f) Person in Finance:** a verify or reject step. Rejecting reverses the payment by an audited entry; it is never deleted.
4. **Payments recorded by a partner** in its portal count only after the receiving side verifies them. Payments recorded by the receiving side's own staff count at once and carry their check status.
5. **Customer messages go out only through a configured provider**, with the customer's consent for that purpose. Service and promotional consent are separate, and an opt-out is honoured everywhere. Delivered, read and opened are shown only when the provider reports them.
6. **The warranty rule from the brief** becomes a start option on the warranty policy: "4 calendar months after the dealer's purchase, whatever the retail sale date". The company's current rule (Option A) is not changed without the Super Admin choosing it.
7. **Choices the brief leaves open** become settings with safe defaults:
   - **Reward points:** given after the invoice is fully paid (default), or at invoicing.
   - **Claims inside the 4-month grace period:** go to the selling partner as a replacement.

## Phases in detail

### Phase A: corrected hierarchy (built)
Code: `backend/src/modules/partners/dealers.js` (new), with changes in `network.js`, `portal.js`, `model.js`, `scopes.js`, `validators.js` and `index.js`. Screens: `frontend/src/features/portal/trade/DealerAdd.tsx` (new), `Selling.tsx`, `Buying.tsx`, `frontend/src/features/partners/PartnersTab.tsx`. Tests: `backend/tests/partners-dealers.test.js`.

- **Partner codes.** Every partner has a code by kind: `VND-001`, `DST-001`, `DLR-001` (`TradePartner.code`, unique per company). Partners added before codes existed get one, oldest first, the next time the Partners list or a partner is opened. The Partners search finds a code too.
- **One distributor per dealer.**
  - A partial unique index on `TradeLink` (`tenantId`, `dealerId`, `active: true`, named `one_active_distributor`) holds the rule in the database.
  - `POST /partners/links` and re-opening an ended link (`PATCH /partners/links/:id`) are refused while the dealer has another distributor. Staff see which one, and are pointed to Move dealer.
  - Ending a link records when, by whom and why (`endedAt`, `endedBy`, `endReason`); the link itself is kept.
  - If older data already has a dealer on two active links, the index is not built and the server logs an error naming the fix (end the extra link). The services refuse a second link either way.
- **Move dealer (Super Admin only).** Partners › a dealer › Move dealer (or Assign a distributor).
  - `GET /partners/network/:id/reassign` shows what is open with the current distributor: unpaid bills and the amount, packed sales, shipments on the way, waiting orders, open returns and claims.
  - `POST /partners/network/:id/reassign` with `{ distributorId | null, reason, creditDays, creditLimit, blockOverdue }`. `null` leaves the dealer buying from the company only.
  - A sale packed and not dispatched blocks the move: the distributor dispatches or cancels it first.
  - In one transaction: the current link ends, the dealer's waiting orders to it are cancelled, waiting requests are withdrawn, and the new link starts. Two moves at the same moment: one goes through.
  - Bills, payments, returns and claims with the old distributor stay with it. It still sees the dealer under My dealers ("no longer your dealer"), can record its payments and decide its returns, and can sell it nothing new or change its terms.
  - Audited (`partner.dealer_reassign`); the old distributor, the new one and the dealer are told.
- **A distributor adds its own dealers** (Selling › My dealers › Add a dealer). It types a phone, email or GSTIN and checks first (`GET /portal/trade/dealers/check`). Matching is on the last 10 digits of the phone, the email and the GSTIN of the company's customers. The answer is one of:
  - **new:** register it (`POST /portal/trade/dealers`). A taken login email is refused before anything is made. Then, in one transaction: the dealer's customer record (tagged Dealer), the trade partner (`registeredBy`, code) and the link with the credit terms it gives. Then, if asked, the first login and its invitation. Audited (`partner.dealer_register`); every Super Admin is told, with a link to the dealer.
  - **unassigned:** a dealer with no distributor. It sends a request (`POST /portal/trade/dealer-invites`) with its terms and a note.
  - **yours** or **invited:** nothing to do.
  - **unavailable:** another distributor's dealer, a distributor, a partner switched off, or one of the company's own customers. One message for all of them: it never says which, never names the other distributor and never returns an id.
  - A company customer is refused because its record holds the company's invoices and payments, which a login chosen by the distributor would then read. When a distributor tries to register one, nothing is made, the attempt is audited (`partner.dealer_register_refused`) and every Super Admin is told, with a link to the customer, so the company can make it a dealer and link it if it agrees.
- **Requests** (`DealerInvite`: pending, accepted, declined, withdrawn).
  - The dealer sees them under Buying › Suppliers and accepts or declines with a reason (`POST /portal/trade/dealer-invites/:id/decide`). Accepting makes the link in one transaction and withdraws the dealer's other waiting requests: two requests accepted at the same moment, one wins.
  - The distributor sees the requests it sent under My dealers and withdraws a waiting one (`…/:id/withdraw`).
  - The partner guard (`scopes.js`) holds each request to its two sides.
- **Logins of a dealer it registered.** The distributor adds them and sends invitations again (`/portal/trade/dealers/:id/logins…`), while the dealer is still its own. A dealer that joined by request, or was added by the company, keeps its logins with the company. Only the company switches a login off.
- **Dealer portal.** Buying › Suppliers lists the company, its one distributor with its phone and email, and a former distributor only while it still owes it (with no contact details). New orders go to the company or its assigned distributor only; an order to any other distributor is refused.
- **Tests** (`partners-dealers.test.js`, 11): codes and one active link (also in the database); registration with a login and the Super Admin's notice; another distributor's dealer refused without naming it (by phone and GSTIN, on check, register and request); a company customer refused with the same words and the Super Admin told; a taken login email leaving nothing behind; a request accepted, a request withdrawn and one declined; two requests accepted at once; a move blocked by a packed sale, two moves at once, history kept, the old distributor's limits after the move; a dealer moved to the company only; re-opening an ended link refused; portal logins refused on staff and distributor routes.

### Phase B: payment proof and checks
- **One record of each transaction reference** (`PaymentReference`): normalised reference, mode group, the payments it belongs to, and the file hashes.
  - It has a unique index per company, so two payments cannot claim one reference, even at the same moment.
  - One transfer spread over several bills is one reference.
- **Proof:**
  - Each payment carries proof files: a screenshot, a statement extract or a receipt photo.
  - Proof is required for every non-cash payment and optional for cash; both are company settings.
  - Covered payments: customer receipts, vendor payments, partner payments, order payments and portal payments.
- **Checks on save:**
  - format by mode;
  - reference reuse, which is refused and names the payment that used it;
  - the same file used before, which is flagged;
  - a Razorpay `pay_…` ID, looked up when Razorpay keys are set.
- **Bank statement matching:**
  - Upload a CSV or Excel statement. The date, narration, reference and credit/debit columns are found automatically, and can be corrected.
  - A payment is matched by reference in the narration or reference column, with the amount within ₹1 and the date within 3 days.
  - Matched payments become "Found in statement"; unmatched statement lines and payments are listed.
- **Verification page (Finance and Super Admin):** tabs Waiting, Flagged, Verified and Rejected; the proof viewer; verify; reject as not genuine, with a reason, which reverses the payment.

### Phase C: customer CRM
- **Customers:** one list across the company's customers and dealers' end customers. Each shows dealer and distributor, products and serials, warranty, service history, messages and consent.
  - A distributor or dealer sees only its own customers, as today.
  - A vendor sees none.
- **Groups:** filters for distributor, dealer, city, district, state, brand and model, purchase date, warranty status, pending service, inactive, commercial or residential, past campaign and consent. Groups can be saved.
- **Channels:**
  - WhatsApp: the existing Cloud API and approved templates.
  - Email: the existing organisation relay or SMTP.
  - SMS: new, with a gateway set in Channel integrations (DLT entity ID, sender ID and template IDs). With no gateway it says so and sends nothing.
- **Templates:** a category; a body per channel; fields for customer, product, serial, warranty end, service date, company, contact, event date and place.
- **Campaigns:** type, channels, audience, content, then send now or at a time.
  - Each recipient and channel gets its own message record: queued, sent, failed, delivered or read as the provider reports.
  - Opted-out and unconsented customers are skipped and counted.
  - Monthly safety limits apply.
- **Public pages:** unsubscribe, invitation reply (Attending / Not attending / Interested), and product enquiry. An enquiry becomes a lead.
- **Service follow-ups:**
  - after installation;
  - maintenance;
  - feedback after service;
  - warranty ending.
  - Each can be assigned, the customer's response noted and the next one set.
- **Automations:** every timing is a setting.
- **Analytics:** targeted, sent, delivered, failed, replies, enquiries and unsubscribes, by channel.

### Phase D: dashboard
- **Network figures:** sales, purchases, vendor payables, partner receivables, vendor / distributor / dealer counts, units in stock, pending warranty claims, pending gift requests, and a monthly purchase vs sales chart.
- **Customer figures:** customers, groups, campaigns this month, delivery and replies.
- Each figure opens its page.

### Phases E–I

These follow VENDOR_SCM_PLAN phases 4–8 (E) and the brief's sections 13, 10, 6.3, 9.5, 18, 5 and 17–20. Each phase is planned in detail here when it starts.

## Rules every phase keeps

- **What keeps working:** what works today keeps working, and existing records are not rewritten to fit.
- **Where access is enforced:** every restriction is enforced in the API and the database query, and has a test.
- **Money and stock:** when they touch two parties, they are written in one MongoDB transaction.
- **Honest outcomes:** nothing is reported as sent, paid, verified or delivered unless it was.
- **Test data:** none goes into the live database.
