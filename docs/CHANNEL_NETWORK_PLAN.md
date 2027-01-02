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
| B | Payment proof and transaction checks on every payment | built and committed |
| C | Customer CRM: one customer list across the network, groups, SMS / WhatsApp / email campaigns, follow-ups, announcements, festivals and invitations, templates, schedules, replies, history, analytics, preferences, channel set-up | built and committed |
| D | Super Admin dashboard: network and customer figures | built and committed |
| E | Goods receipt with inspection, shortage and damage claims, sales-through for vendors, a serial's whole life (VENDOR_SCM_PLAN phases 4–7) | built and committed |
| F | Partner Rewards: points rules, campaigns, ledger, tiers, gifts and redemptions, direct gifts, coupons, sales targets | Built and committed: F1 (points, campaigns, ledger, tiers), F2 (gifts, redemptions, direct gifts), F3 (coupons) and F4 (sales targets) |
| G | Finance: every credit relationship on one page, credit increase requests by distributors and dealers, receivables, payables, aging, finance dashboard, action centre | Built and committed: G1 (credit accounts, requests, history), G2 (dashboard, aging) and G3 (action centre) |
| H | Price lists by partner type, quantity slabs and campaign; a distributor's own dealer prices; downstream sales monitoring; warehouses with racks, transfers and stock audits; the reports centre | Built and committed: H1 (price lists), H2 (downstream sales), H3 (warehouses) and H4 (reports centre) |
| I | End-customer pages, partner staff roles, conversations between allowed parties, two-factor sign-in, the 4-month warranty rule option | built and committed |
| J | One lifecycle page per purchase order, one replacement register for partner and vendor claims, a shortage at a partner's receipt that changes stock | built and committed |
| K | Vendor profile and detail tabs, product specifications and barcodes with scanning, the Phase J leftovers | built and committed |
| L | The vendor portal profile, the order-status race and the owed total of a short-closed order, the barcode edge cases | built and committed |

## What exists, against the corrected brief

| Brief | Exists | Gap |
|---|---|---|
| 1.1 One distributor per dealer | `TradeLink` lets a dealer be linked to several distributors | Built in phase A |
| 1.2 Privacy | The partner guard holds every portal query to the partner's own records; a dealer never sees its distributor's other dealers | Built in phase A (the supplier list, the add-dealer answers) |
| 7.4 / 8.2 Dealer registration | Only the Super Admin adds partners | Built in phase A |
| 3 Vendors | Vendors with logins, credit account, quotes, orders, dispatch with serials, payments; PAN, bank account (kept encrypted, shown masked), the brands it supplies, documents with expiry notices, and a standing (active, on hold, blocked) | Built in phase K1, with the vendor's page and its tabs (overview, orders, bills, payments, claims, quotes, documents, statement). A vendor reads its own profile in its portal, read only, built in phase L1; a cancelled cheque cannot be given another kind (phase L1) |
| 4 Purchasing | Requests → quotes → orders → dispatch → receipt → bill | A serial's life from the vendor's order built in phase E4; one lifecycle page per order built in phase J1; the order's status made safe against changes at the same moment, and what a short-closed order owes made exact, in phase L2 |
| 5 Warehouse | One company stock figure; partner stock by owner | Inspection on receipt and quarantine built in phase E1; warehouses with racks, transfers between warehouses and stock audits built in phase H3 |
| 6 Products | Catalogue, one photo (`photoId`), a low-stock level (`lowStockAt`) and a reorder quantity (`reorderQty`), a default vendor, price list file, serial register from the first partner sale | Specifications and a barcode, with barcode scanning, built in phase K2; reward points by product built as point rules in phase F1; price lists by partner type and slab built in phase H1. A barcode is held to one product in any case and in either reading of the one number, by the database itself, from phase L3. A product has one photo, not several (this row listed images and the reorder level as gaps before phase K; the photo and the reorder level were there already) |
| 9 Sales | Company → distributor / dealer sales, distributor → dealer, dealer → customer, all linked; dispatch and receipt with serial scans | Vendor sales-through built in phase E3; the downstream monitoring page built in phase H2; a shortage reported at a partner's receipt built in phase J3 |
| 10 Finance | Credit per relationship, statements, spread payments, advances, vendor notes | Built in phase G: every credit account on one page and increase requests from distributors and dealers (G1), aging and the finance dashboard (G2) |
| 11 Returns | Returns between partners, warranty claims | Shortage and damage claims to vendors built in phase E2; one replacement register for partner and vendor claims built in phase J2 |
| 12 Warranty | Policies by model / category / brand, grace period, daily start job, claims | The vendor's warranty on received units built in phase E4; the brief's rule (start 4 months after the dealer's purchase, not moved by the retail sale) built in phase I1 |
| 13 Rewards | — | Built in phase F |
| 14–16 Portals | Vendor, distributor and dealer portals | Built: add dealer (phase A), rewards, gifts, coupons and targets (phase F), credit requests (phase G1) |
| 17 End customers | Public service report page | Built in phase I4 |
| 18 Reports | Billing, staff, partner reports | The 20 network reports built in phase H4; the replacement register (phase J2) makes 21 |
| 19 Notifications | Rules engine, portal notices | Built in phase I5 |
| 20 Security | Roles, sessions, login history, audit log, encryption of secrets | Built: partner staff roles (phase I3), two-factor sign-in (phase I2) |
| Customer CRM | Customers, WhatsApp inbox and bulk campaigns, email, birthday wishes | Built in phase C |
| Payment proof | Payments record mode and reference | Built in phase B |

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
   - **(f) Person in Finance:** a verify or reject step. Rejecting reverses the payment in one audited transaction; the check and its money records stay on record.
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

### Phase B: payment proof and checks (built)
Code: `backend/src/modules/payproof/` (new: `model.js`, `refs.js`, `checks.js`, `razorpay.js`, `service.js`, `statement.js`, `scopes.js`, `validators.js`, `index.js`). It is called from every place money is recorded: `services/billing.service.js` (receipts), `billing-plus/spread.js` and `purchases.js` (spread receipts, vendor payments), `procure/service.js` (order payments), `partners/trade.js` (dealer to distributor) and `serviceops/jobs.service.js` (collections on site). Screens: `frontend/src/features/payproof/ProofFields.tsx` and `ChecksTab.tsx` (Billing › Payment checks), `frontend/src/features/portal/trade/PaymentChecks.tsx` (portal Money › Proof & reports). Tests: `backend/tests/payproof.test.js`.

- **One check per payment event** (`PaymentCheck`). A payment spread over several bills is one check, with all its money records (`paymentIds`). Kinds: `receipt` (money in), `vendor` (money out), `trade` (a dealer paying its distributor). States: waiting, flagged, verified, rejected.
- **The reference register** (`PaymentReference`, unique per company on group and key).
  - Bank (UPI, IMPS, NEFT, RTGS) and Razorpay references are registered once in the company, whatever kind of payment used them. A cheque number is registered per payer (`customerId:number`; the company itself for cheques it writes).
  - A second use is refused (409 `REFERENCE_USED`). Staff are told which payment has it; a partner is not. The unique index also refuses two payments saved at the same moment.
  - The reference is compared without spaces, dashes or a typed label: "UTR: 4123 5678 9012" and "412356789012" are the same.
  - Card approval codes are not registered (they repeat); cash and Other are not either.
  - A payment deleted as a mistake (Delete payment) frees its reference for the corrected entry.
- **Format by mode**, flagged (never refused): UPI 12 digits; bank transfer 12 digits (IMPS) or a 16–22 character UTR; cheque 6 digits; card 4–30 letters and digits. A missing reference on a non-cash payment is flagged too.
- **Proof files.**
  - Every payment form has "Attach screenshot, receipt or statement" (up to 5 files: JPEG, PNG, WebP or PDF, 10 MB each). Staff upload with purpose `payment.proof`; partners to `POST /portal/trade/files` (`portal.payment`).
  - Each stored file now keeps its SHA-256. The same file on a second payment is flagged with the payment that had it.
  - The rule is the Super Admin's (Payment checks › Rules): proof for every payment except cash (default), every payment, or none, plus "Refuse a payment without its proof" (off by default: the payment is saved and flagged "Proof missing", so existing forms and API clients keep working).
  - Proof can be added afterwards from the check (`POST /payment-checks/:id/proof`).
- **Razorpay.** With the company's own Razorpay keys (Rules › Razorpay; the secret is stored encrypted and never returned), a `pay_…` reference is looked up: captured in INR for the same amount, the payment is verified at once ("Verified by Razorpay"); another amount, another status or an unknown id is flagged. Keys are tried when saved: keys Razorpay refuses are not saved. Without keys, or when Razorpay cannot be reached, the payment is marked "not looked up", never passed.
- **Payments partners report** (`POST /portal/trade/payment-reports`).
  - A distributor or dealer reports a payment it made to the company; a dealer also to a distributor it buys from. Proof is required, cash aside. It can name the bills it pays.
  - The reference is taken at once. Nothing counts until the receiving side verifies it: Finance for the company (the receipts are made then, onto the named invoices still open), the distributor for its own sales.
  - Finance is told (everyone with `payments.verify`); the distributor is told in its portal; the partner is told of the decision.
- **Verify and reject** (`POST /payment-checks/:id/verify`, `…/reject`; in the portal `/portal/trade/payment-checks/:id/…` for the distributor that was paid).
  - Reject needs a reason. A payment already counted is reversed in the same transaction: its receipts or vendor payments are deleted the way a mistaken entry is (kept in the database, marked deleted), so the invoices and bills owe again; a payment between partners is marked reversed (`TradePayment.reversedAt`) and comes off the sales it paid, the statement and the balances.
  - The check stays, rejected, with who decided and why. Its reference stays used, unless the person rejecting ticks "the reference was mistyped".
  - A verified payment can still be rejected later (a cheque that bounced).
  - Payments between a dealer and its distributor are decided by the distributor only; the company sees them, read only.
- **Bank statements** (Payment checks › Bank statements).
  - Upload the statement as CSV or Excel (.xlsx). The header row is found in the first 30 rows, and the date, narration, reference and money in/out columns (or one amount column with Dr/Cr) are recognised for the usual Indian bank layouts. They can be chosen by hand. Old .xls files and PDFs are refused with what to do instead.
  - Each line is matched to a recorded payment in the same direction: first by its reference in the line's reference or narration (amount within ₹1, else "reference, other amount"); then by amount within ₹1 and date within 3 days when only one payment fits.
  - Finance ticks the matched lines and verifies them in one go; each check is then linked to the statement line ("In the bank statement").
  - Payments recorded for the statement's days (not cash) that no line matches are listed: the money may never have come in.
- **Permission** `payments.verify` (catalogue version 13): Finance and the Super Admin by default, all branches. Admin staff do not get it by default. The proof rule is readable by whoever records money (a technician collecting on site too); the live reference check, which names the other payment, by office roles only.
- **The payment forms** show, as the reference is typed, whether it fits the mode and whether it is used already (`GET /payment-checks/reference`). Covered: invoice payment, receive across invoices, pay a vendor (bill, on account, across bills), purchase order payment, collection on a service job, the distributor's record of a dealer's payment, the partner's own report.
- **Demo data** uses references that fit their modes, each used once.
- **Tests** (`payproof.test.js`, 15): reference reading, statement dates and amounts, header detection and the .xlsx reader; a receipt flagged for format and missing proof, proof added later, verified; reuse refused in another spelling, on a vendor payment and five at the same moment (one saved), cheques per payer, a deleted receipt freeing its reference; a reused proof file flagged; the refuse-without-proof rule and who can change it; Razorpay with no keys, refused keys, captured, wrong amount and unknown id; reject reversing an invoice and a vendor bill, the reference kept or released; an order payment's check; a dealer's report to the company (proof required, another login's file refused, counted only when verified, the reference refused again without details); a report to a distributor decided only by it; a distributor's own record rejected and reversed off the sale and statement; the partner guard; a CSV statement matched by reference and by amount and date, verified in one go, a missing payment listed, columns chosen again, a PDF refused.

### Phase C: customer CRM (built)
Code: `backend/src/modules/outreach/` (new: `model.js`, `contacts.js`, `channels.js`, `fields.js`, `templates.js`, `campaigns.js`, `followups.js`, `public.js`, `overview.js`, `validators.js`, `index.js`), with changes in `whatsapp/bulk.service.js` (templates with any number of body blanks), `mail/service.js` (the unsubscribe header) and `config/permissions.js`. Screens: `frontend/src/features/outreach/` (Customer CRM in the menu, tabs Customers, Campaigns, Follow-ups, Templates, Settings) and the public page `/c/:token` (`PublicOutreach.tsx`). Tests: `backend/tests/outreach.test.js`.

- **Endpoints** (feature `whatsapp`; Postman folder "Outreach"):
  - `/outreach/overview`; `/outreach/contacts` (list with every filter, `refresh`, `consent`, `/:id`, `/:id/prefs`), `/outreach/options`, `/outreach/groups`.
  - `/outreach/templates`; `/outreach/campaigns` (`preview`, create, `/:id`, `stop`, `resume`, `cancel`), `/outreach/analytics`.
  - `/outreach/followups` (list, add, change, `done`, `cancel`); `/outreach/settings` (and `settings/test`), `/outreach/automations`.
  - Public, no login: `GET /public/c/:token`, `POST …/rsvp`, `…/enquiry`, `…/stop`.
- **Jobs:** sending (every 20 seconds), WhatsApp delivered, read and replied (every minute), follow-up automations (every hour), the customer list rebuild (every 15 minutes, once a company has used the list).
- **Tests** (`outreach.test.js`, 8):
  - who may get a message on each channel and purpose, and a WhatsApp STOP; filling the fields, and leaving out a person whose field is empty;
  - one list from the company's customers and a dealer's retail sales, matched on the phone, partners' own records left out, its filters, a saved group, staff's changes kept through a rebuild, and portal logins and staff without access refused;
  - consent recorded for many with how it was given;
  - an SMS and email campaign: refused while no channel is set up, a private gateway address refused, the API key never returned, only the person who agreed gets it, the gateway's call checked, a refused SMS failing with the key masked, the monthly limit refusing a campaign, and "everyone who has not said no";
  - the public page: an altered link, an invitation reply changed, an enquiry becoming a lead, stopping promotional email, and the address masked;
  - WhatsApp with a three-blank template, a person with an empty blank left out, and read status from Meta;
  - follow-ups: the automation made once even when two runs meet, its SMS sent, a promotional template refused, the branch admin seeing only its own, done with the next one, a second done refused, moving one and who may give it to another person; analytics and the overview.

- **One customer list** (`Contact`, one row per person, matched on the last 10 digits of the phone, else the email). It brings together:
  - the company's customers, leaving out the business records of its distributors, dealers and vendors;
  - dealers' end customers, from their retail sales and the serial register.
  - Each row shows its dealer and distributor, products and serials with their warranty end, service jobs (the last one, how many are open), messages, replies and consent.
  - The list is rebuilt from those records every 15 minutes and on Refresh. A rebuild never touches what staff set on the row: consent, type (residential or commercial), district, notes.
  - Staff with `outreach.view` see the whole list. Portal logins (distributors, dealers, vendors) never reach it; a dealer keeps its own customer list in the portal, as today.
- **Groups:** filters for distributor, dealer, city, district, state, brand, model, purchase date, warranty status (active, ending in 30 days, ended, none), open service, inactive (no purchase or service for N months), type, consent and past campaign (got it, replied, did not reply). Filters can be saved as a group.
- **Consent** (decision 5):
  - Each channel (WhatsApp, SMS, email) records two answers: service messages and promotional messages. Each is yes, no or not asked, with a log of who changed it, when and how.
  - **Service messages** (follow-ups, maintenance, warranty) go unless the answer is no.
  - **Promotional messages** (new products, festivals, invitations, announcements) go only where the answer is yes. The Super Admin can choose instead "everyone who has not said no", with the warning that WhatsApp's and TRAI's rules ask for opt-in.
  - Staff record consent for many at once, and say how it was given (at purchase, on a form, by phone).
  - A WhatsApp STOP stops every WhatsApp message.
  - Every email carries an unsubscribe link and a `List-Unsubscribe` header; the person's page lets them stop promotional or all messages on any channel.
- **Channels** (Customer CRM › Settings):
  - **WhatsApp:** the connected Cloud API number and an approved template. Body blanks are filled from the customer's fields; templates with header blanks or a header photo are not offered.
  - **Email:** the organisation mail relay (Mail › Settings).
  - **SMS (new):** any HTTPS SMS gateway. The settings hold its address, GET or POST, the parameters with `{to}`, `{message}`, `{sender}`, `{entity_id}`, `{template_id}` and `{api_key}` in them, the DLT entity ID, the sender ID and how a success is recognised. The API key is stored encrypted. A test message can be sent. The gateway address must be public HTTPS, and redirects are not followed.
  - A channel that is not set up says so: nothing is sent on it, and a campaign cannot choose it.
  - Delivered and read are shown for WhatsApp, as Meta reports them. Email and SMS show "accepted by the server or gateway", never "delivered".
- **Templates:**
  - Each template has a category (service follow-up, maintenance, feedback, warranty, new product, festival, invitation, announcement, other) and a purpose (service or promotional), plus a body for each channel: the SMS text with its DLT template ID, the email subject and text, and the WhatsApp template with a field for each blank.
  - Fields: `{name}` `{first_name}` `{product}` `{serial}` `{warranty_end}` `{service_date}` `{company}` `{contact}` `{event_date}` `{event_place}` `{link}`. `{link}` opens the person's own page: the invitation reply, the product enquiry, or their message preferences.
- **Campaigns:**
  - A campaign has a category and purpose, its channels (every chosen channel, or the first one each person can get), an audience (filters, a saved group, or people picked by hand, one or many), a template, and for an invitation the event date and place. It is sent now or at a time up to 90 days ahead.
  - A preview counts, for each channel, who gets it and who is left out and why: no consent, said no, no number or email, channel not set up, already in the list.
  - Each person and channel gets its own message record: queued, sending, sent, failed or skipped, then delivered or read for WhatsApp.
  - A job sends every 20 seconds at the set rate. Each message is claimed once, so no one gets it twice, and consent is checked again at send time.
  - **Monthly limits:** SMS 1,000 and email 2,000 by default, changed by the Super Admin; WhatsApp keeps its own monthly limits. A campaign that reaches a limit stops with the reason and can be resumed.
  - A sending campaign can be stopped and resumed; a scheduled one can be cancelled.
- **Public page** (`/c/:token`, no login). The link is signed and belongs to one message. On it the person can:
  - answer an invitation: attending (with how many), not attending, or interested;
  - send a product enquiry, which becomes a lead with the campaign as its source;
  - stop promotional or all messages, on one channel or every channel.
  - A wrong or altered link shows "not found". The page is rate limited.
- **Follow-ups** (`FollowUp`):
  - Kinds: installation check after a sale, maintenance every N months, feedback after a service job is resolved, warranty ending, and ones added by hand.
  - **Automations** (Settings): each kind is on or off, with its timing (days after the sale, months between visits, days after the job, days before the warranty ends), who gets it, and optionally a template sent to the customer on the chosen channels, as a service message.
  - A job checks every hour and creates each one once per serial or job and cycle; the person it is given to is notified, and the notification opens it.
  - Staff with `outreach.followup` see the ones given to them; with `outreach.view`, all of them, and they also add follow-ups by hand and give them to others. They record the outcome (reached, no answer, not interested, service booked, other) with a note, and set the next one. A follow-up can be moved to another date; a closed one cannot be closed twice.
- **Analytics:** for a period and per campaign, by channel: targeted, sent, delivered, read, failed, skipped, replies, enquiries and unsubscribes.
- **Permissions** (catalogue version 14):
  - `outreach.view`: the list, campaigns and analytics.
  - `outreach.send`: campaigns, templates, groups and recording consent.
  - `outreach.followup`: working on follow-ups.
  - `outreach.manage`: channels, the consent rule, limits and automations.
  - The Super Admin has all four. Admin staff and Sales admins get `outreach.followup`.

### Phase D: dashboard (built)

Code: `backend/src/modules/partners/dashboard.js`; screens: `frontend/src/features/dashboard/network.tsx` (with `kpi.tsx`, the figure tile shared with the rest of the dashboard); tests: `backend/tests/network-dashboard.test.js`.

- **Endpoint:** `GET /partners/dashboard?range=…` (the dashboard's own range: this month, last month, custom and the rest). It needs `dashboard.view` and at least one of the permissions below.
- **The whole company only:** partners, their sales and their stock have no branch. So the figures are worked out only while **All branches** is open. With one branch open, or for a person held to one branch, the answer is `allBranches: false` and the page says to choose All branches. Nobody held to a branch sees the other branches' money through it.
- **Each part needs the permission of the page it opens.** The API leaves out a part the person may not see:
  - **Partners** (`customers.view` for distributors and dealers, `vendors.view` for vendors): active and switched-off counts, new in the period, dealers without a distributor, dealers added by distributors.
  - **Sales** (`billing.view`):
    - sold to the network in the period, split between distributors and dealers;
    - distributors' sales to dealers, and dealers' retail sales (amount, sales, units);
    - what waits: partner orders, returns to decide, sales packed and on the way.
  - **Receivables** (`billing.view`):
    - what distributors and dealers owe the company: their customer balances, the same as Billing;
    - overdue invoices;
    - what dealers owe their distributors, less advances, and how much of it is overdue. A sale with no due date is never overdue.
  - **Purchases** (`purchases.view`): billed in the period, what is owed to vendors, overdue bills, and open purchase orders: waiting for the vendor and dispatched. An older order with no vendor side counts as waiting.
  - **Stock:** the company's own units (`inventory.view`); the units held by distributors and dealers, on the way, and in inspection or quarantine (`customers.view`).
  - **Warranty claims** (`warranty.view`): open, with the company or with distributors, the oldest in days, raised and closed in the period.
  - **Payments to check** (`payments.verify`): waiting and flagged checks on receipts and vendor payments (phase B).
  - **Sales against purchases** (`billing.view`, purchases with `purchases.view`): month by month for the last 12 months. The figures are the same as Billing › Overview: invoices less credit notes, and vendor bills.
- **Every figure is counted from the records** when the page asks; none is stored or typed in.
- **Customer figures:** the Customer CRM's overview for this month (`outreach.view`): customers and how many agreed to offers, campaigns and saved groups, messages sent (with WhatsApp delivered), replies, and follow-ups due and late.
- **Each figure opens its page:** Partners (network, sales, orders, returns, claims), Billing (purchases, buying, inventory, checks) and Customer CRM (campaigns, follow-ups).
- **Gift requests** were left out until phase F, because rewards did not exist yet. Phase F2 added "Gift requests waiting" (redemptions and direct gifts to approve, and those to dispatch), shown to whoever has `rewards.view`.
- **Tests** (`network-dashboard.test.js`, 2):
  - every part against records made for it:
    - sales to distributors and dealers, sales between partners, a retail sale;
    - an advance between a dealer and its distributor;
    - a sale with a future due date and one with none;
    - invoices and a UPI receipt;
    - bills and an open purchase order;
    - the company's and partners' stock, units on the way and in quarantine;
    - claims with the company and with a distributor;
    - a payment to check;
    - the 12-month trend;
  - one branch open, a branch admin, a finance user seeing receivables, purchases and checks, and a technician and a distributor login refused.

### Phase E: goods from vendors, from the receipt to the end customer

This is VENDOR_SCM_PLAN phases 4–7, built in four parts, each committed on its own.

- **E1: goods receipt with inspection (built).** Code: `backend/src/modules/procure/inspect.js`; screens: `frontend/src/features/billing/tabs/Receipts.tsx` (Billing › Buying › Goods receipts, and Goods that arrived on an order); tests: `backend/tests/procure-inspection.test.js` (2).
  - Serials are scanned at the receipt (scanner, typing, pasting, a CSV / Excel / text file, or the phone's camera where the browser reads barcodes) and compared with the vendor's dispatch list: missing and unexpected serials are named.
  - Each serial becomes a unit in the serial register, held by the company, with its vendor, order, receipt and batch.
  - With inspection nothing goes into stock until it passes. Damaged goods go to quarantine with the reason and photos. Inspection is done in steps; the receipt is done when nothing is left.
  - The company sends only units it holds in stock or that were returned to it. A unit waiting for inspection or in quarantine is refused, and the reason is named.
  - Partners never see the receipt or inspection steps of a unit.
  - Endpoints: `POST /procure/orders/:id/receive` (serials, batch, dispatch, inspection added), `GET /procure/receipts`, `GET /procure/receipts/:id`, `POST /procure/receipts/:id/inspect`.
  - Tests:
    - every refusal before anything is saved: serials twice, the wrong count, already in the register, listed on another order or another line, a dispatch of another order;
    - missing and unexpected serials, and the vendor's list updated;
    - no stock until it passes;
    - inspection in two steps, by serial and by quantity: a reason needed, photos only, a unit decided once, no more than is left;
    - stock equal to what passed;
    - quarantine;
    - a unit waiting or in quarantine refused when sending, and a passed one sent;
    - the distributor seeing only its own event;
    - a plain receipt into stock at once;
    - a missing serial arriving later;
    - an order with no vendor list;
    - two inspections of one unit at once;
    - who may read and who may inspect.
  - A big delivery can be received in sittings ("More is still to be scanned"), compared with the vendor's list before it is saved (correct, wrong, duplicate, missing, with counts, filters and pages, quick at 5,000 serial numbers), and kept on the device until received; a receipt of thousands is read a page at a time (`GET /procure/receipts/:id/units`) and passed with one tick (`passRest`). Tests: `backend/tests/procure-receiving-report.test.js` (9), `frontend/e2e/receiving-1000.spec.ts`.
  - Full details: VENDOR_SCM_PLAN phase 4 "As built" (4b).
- **E2: shortage and damage claims (built).** Code: `backend/src/modules/procure/claims.js`; screens: `frontend/src/features/billing/tabs/Claims.tsx` (Billing › Buying › Claims), "Claim from the vendor" in a receipt's window (`Receipts.tsx`), and the vendor portal's Claims (`frontend/src/features/portal/claims.tsx`); tests: `backend/tests/procure-claims.test.js` (3).
  - From a receipt, staff raise a claim to the vendor:
    - a shortage: the missing serials, or less than the vendor's dispatch said of goods without serials;
    - damage: the quarantined units, or a damaged quantity, with the inspection's photos.
  - One claim per unit or quantity, checked so that two claims raised at once cannot claim the same goods.
  - The vendor sees its own claims in the portal, with the photos, and agrees or disputes with the reason. Staff are told.
  - Staff settle a claim by:
    - a replacement: a receipt against the claim, inspected like any other. A damage claim's replacement comes in free and is never billed twice. A serial claimed missing that turns up on an ordinary receipt counts too.
    - a debit note (damage only): the existing vendor note, against the order's bill. It settles the claim when it is approved; cancelling it opens the claim again.
    - not coming (shortage only): bills are made from what arrived, so these goods were never billed.
  - Sending damaged units back to the vendor is recorded: they leave quarantine and are never sent to a partner. A unit sent back may come back as its own replacement.
  - Every step is in the claim's history and the units'. Distributors and dealers never see a claim.
  - "Report to vendor now" on a receipt (`GET` and `POST /procure/receipts/:id/report`): one press raises the claims for everything damaged, wrong (not on the vendor's list) or missing, records the damaged and wrong units as sent back, and tells the vendor in its portal at once, with the serial numbers, reasons and photos. A damage claim and a shortage claim are raised together, linked ("Reported together with"); nothing is claimed twice, whoever presses. No email is sent, and the screen says so. The courier of the goods sent back can be added afterwards, once. Full details: VENDOR_SCM_PLAN phase 5b.
  - Endpoints: `GET/POST /procure/claims`, `GET /procure/claims/:id`, `POST /procure/claims/:id/replacement`, `/debit-note`, `/short`, `/return`, `/cancel`; `GET /portal/vendor/claims`, `GET /portal/vendor/claims/:id`, `POST /portal/vendor/claims/:id/answer`. `GET /procure/receipts/:id` now also gives the receipt's claims, what the vendor's dispatch said of each line and which line each missing serial is.
  - Tests:
    - the refusals: not missing, more than the dispatch said, no quantity, damage on a receipt not inspected, units not in quarantine, more than was damaged, claimed twice, and who may raise and read;
    - the vendor's portal: its own claims only, a dispute needing a reason, changing its answer, staff told, no staff names;
    - a replacement in part, then the last serial arriving on an ordinary receipt and settling the claim;
    - not coming, with the bill for what came only;
    - a claim withdrawn and raised again, and two claims raised at once;
    - a debit note waiting for approval that blocks the replacement and the withdrawal, its approval settling the claim and the bill, its cancellation opening the claim again, and the Super Admin's own note approved at once;
    - damaged units sent back and refused when sending to a distributor;
    - a unit sent back coming back as the free replacement, through inspection into stock, with nothing more to bill.
  - Full details: VENDOR_SCM_PLAN phase 5 "As built".
- **E3: sales-through for vendors (built).** Code: `backend/src/modules/procure/sales.js`, the record made in `partners/trade.js` dispatchTransfer; screens: `frontend/src/features/portal/sales.tsx` (portal → Sales-through), `frontend/src/features/billing/party/VendorStock.tsx` (a vendor's window); tests: `backend/tests/procure-sales-through.test.js` (1).
  - When the company dispatches units it received on a purchase order, a record is made for each vendor, product and batch: the serials, quantity, the vendor's orders and the day sent.
  - The vendor's portal lists them with where each unit is now: in the market, sold to an end customer, or back with the company. The buyer, its details, the customer, the price and the margin are never in the reply (VENDOR_SCM_PLAN decision 6), and a test checks the reply text for each of them.
  - Staff see, per vendor and product, the units received, waiting for inspection, in quarantine, sent back, in stock, with partners and sold.
  - Endpoints: `GET /portal/vendor/sales-through`, `GET /procure/vendors/:id/stock-flow`.
  - **Confidentiality, walked (resale round):** `tests/procure-vendor-confidentiality.test.js` calls every route under `/portal/vendor` (found from the modules' routers) after the company sold the vendor's units to a distributor, a dealer (who sold one on to an end customer) and directly to a customer, and scans every answer, the vendor's notifications and messages, its PDF bill, and the places it must not reach, for any buyer's name, phone, email, GSTIN, address, the company's invoice numbers, the sale price and margin, and the sale records' ids. A company invoice made straight to an end customer does not mark a unit sold in the vendor's sales-through (open; it reveals nothing).
  - **The courier (resale round):** the vendor's dispatch carries its invoice with the order's payment terms and a courier timeline that both sides update (VENDOR_SCM_PLAN phase 3, "The courier"); routes `POST /portal/vendor/orders/:id/shipments/:shipmentId/status` and `POST /procure/orders/:id/shipments/:shipmentId/status`. Only that vendor and staff with `purchases.view` see the invoice and the courier.
  - The vendor portal's bar on a phone now scrolls sideways: a vendor has nine pages.
  - Full details: VENDOR_SCM_PLAN phase 6 "As built".
- **E4: a serial's whole life and the vendor's warranty (built).** Code: `backend/src/modules/procure/lifecycle.js`, the end date set in `procure/inspect.js` saveSerials; screens: the vendor form and both purchase-order forms (warranty months), Partners › Serial search ("Bought from the vendor"), partner claims and the warranty desk's case page (the vendor's warranty); tests: `backend/tests/procure-vendor-warranty.test.js` (3).
  - **The months:** a vendor has its warranty months (blank for none). A quote line's months go onto the order line made from it, and staff can set them on an order line by hand. A line's own months win, and 0 means none on that line.
  - **The end date:** each unit received is given the vendor's warranty end date, counted from its goods receipt. Units without serial numbers have none.
  - **The serial search (staff only)** shows the unit's whole life:
    - first the vendor's steps: ordered, confirmed by the vendor, listed on the vendor's dispatch (carrier and tracking number, shown only to a login with `purchases.view`: billing and warranty staff without it see the vendor and order a unit came from, not how the parcel travelled);
    - then received, inspected, sent, sold, the warranty and the claims;
    - and a "Bought from the vendor" block: the vendor, its order, dispatch and receipt (linked for staff who can see purchases), the batch, the inspection and the vendor's warranty.
  - **Worked out, not stored:** the vendor's steps come from the order and the dispatch each time. They are not stored as the unit's events, so distributors and dealers never see them, and a test checks the dealer's view has none of them.
  - **Claims and cases:** a partner's warranty claim (staff view) and the warranty desk's case show whether the vendor's warranty covers the unit now, and whether it did on the day the claim was raised. Partners never see it.
  - No new endpoints. `GET /partners/serials/:serial` gains `source`, the vendor steps are now in its `events`, and staff claims and `GET /warranty/cases/:id` gain `vendorWarranty`.
  - Full details: VENDOR_SCM_PLAN phase 7 "As built".

### Phase F: Partner Rewards (brief section 13, and 15.12–15.13 and 16.11–16.13 for the portals)

A new module, `backend/src/modules/rewards/` (plan feature `billing`, like the partner network), and a new staff page, Partner Rewards. Distributors and dealers get a Rewards page in their portal. Four parts, each built, tested and committed on its own.

**Decisions for this phase** (choices the brief leaves open become settings with safe defaults, decision 7):
- **What earns points:** purchases inside the network, that is the company's sales to a distributor or dealer and a distributor's sales to its dealer. The buyer earns. Its kind is the stage (distributor or dealer), so "the same campaign can reward eligible distributor and dealer stages independently". A sale earns when it is dispatched, never while only packed, since a packed sale can still be cancelled.
- **When points count:** once the sale is fully paid (the default), or at dispatch (a setting). Until then they show as waiting. Moving stock between the company's own warehouses never earns: there is no such transfer yet (phase H), and when there is, it is not a sale.
- **Once per unit and stage:** a unit with a serial number earns its base points once per stage, and each campaign's bonus once per stage. A database index holds this. A unit returned and sold again can earn again, because the return took its points back. A line without serials earns once per sale.
- **Returns:** an accepted return takes back the points of the units returned: by serial, or in proportion for lines without serials. Points still waiting for those units are dropped.
- **Unpaid again:** if a payment is later rejected (a bounced cheque) and the sale is no longer fully paid, its points are held again until it is paid. This applies to points counted in the last 180 days.
- **A cancelled invoice:** the company's invoice cancelled after dispatch drops or takes back the sale's points.
- **Whose points:** the points are the company's programme, whoever the seller is. A distributor's sale earns its dealer points the same way.
- **Membership:** qualifying points are those earned, less those taken back. Spending points on gifts never lowers them, so a redemption never downgrades a partner. They are counted over the partner's whole time (the default) or the last 12 months (a setting). The tiers, their thresholds, benefits and an optional extra points multiplier per tier are the Super Admin's to edit. The defaults are the brief's: Bronze from 0, Silver 2,500, Gold 5,000, Platinum 15,000, Diamond 30,000.
- **Permissions** (catalogue version 15): `rewards.view` (see members, points, gifts, coupons and targets), `rewards.manage` (rules, campaigns, gifts, coupons, targets, settings) and `rewards.approve` (approve redemptions and direct gifts, add or take points by hand). The Super Admin only, until given in Roles & features.
- **Reports:** each part's page has its own figures: points issued, redeemed and reversed; gift deliveries; coupon use; target results. The reports centre is phase H; the rewards reports in it are F6.

**F1: points, campaigns, the ledger and membership (built).** Code: `backend/src/modules/rewards/` (`engine.js` works out, counts, holds and takes back points; `service.js` the pages), the points given in `partners/trade.js` dispatchTransfer and taken back in `partners/orders.js` decideReturn; screens: `frontend/src/features/rewards/` (Partner Rewards: Overview, Members, Point rules, Campaigns, Settings) and the portal's Rewards (`frontend/src/features/portal/trade/Rewards.tsx`); tests: `backend/tests/rewards-points.test.js` (5).
- **How it was built:**
  - A sale's points are worked out when it is dispatched, line by line, and saved in the dispatch's own transaction as awards: one per serial number, plus one for the units without serials, for the base points and for each bonus campaign. The rule and campaigns are kept with each award, so changing a rule later changes later sales only.
  - Waiting points count when the sale is fully paid. This is checked after a distributor records a payment, when the partner's points are read (the portal page and the member's window), and every 10 minutes for payments recorded anywhere else (a job). Each sale is counted once, even when two of these run at the same time.
  - Within 180 days of counting, a sale no longer fully paid (a payment check rejected) has its points held again. A cancelled invoice drops waiting points and takes back counted ones.
  - Points by hand need `rewards.approve` and a reason the partner sees. A partner cannot be taken below zero available points.
  - The portal's ledger shows how each line was approved and when, never the staff member's name.
  - Endpoints: `GET /rewards/overview`, `GET|PUT /rewards/settings`, `GET|POST /rewards/rules`, `PATCH /rewards/rules/:id`, `GET|POST /rewards/campaigns`, `PATCH /rewards/campaigns/:id`, `POST /rewards/campaigns/:id/stop`, `GET /rewards/members`, `GET /rewards/members/:id`, `POST /rewards/members/:id/adjust`, `GET /rewards/ledger`; portal `GET /portal/rewards`, `GET /portal/rewards/ledger`.
- **Settings:** the programme on or off, when points count (paid or dispatched), the tiers and how qualifying points are counted.
- **Point rules** (13.2):
  - what earns: a product, a brand, a category, or everything;
  - points per unit, or per ₹ of value before GST;
  - for distributors, dealers or both;
  - a minimum quantity on the line;
  - "verified serial only": only units sold with their serial number;
  - from and to dates.
  - When several rules fit a line, the most specific wins (product, then brand, then category, then everything), then the one giving the most points.
- **Campaigns** (13.3):
  - a points multiplier (for example 2× for a festival) or bonus points per unit (for example 50 points for each 4MP camera bought in January);
  - for whom: all distributors, all dealers, one distributor, the dealers of one distributor, or chosen partners;
  - which products: products, brands or categories, or everything;
  - from and to dates; it can be stopped early.
  - Multipliers do not stack: the highest one that fits a line applies. Bonus campaigns add up.
- **The ledger** (13.4):
  - Every change of points is an entry: earned, taken back (return or cancelled invoice), held (unpaid again), added or taken by hand (Super Admin, with the reason), and in later parts redemption, release and target bonus.
  - Each entry holds the partner, the time, the points, the balance after, the qualifying points, the sale and its invoice number, the rules and campaigns, the serial numbers, and who approved it.
  - Each partner's account keeps the available, waiting, earned, redeemed and taken-back points, changed only in the same transaction as its entry.
- **Membership** (13.9): the partner's tier, the points to the next tier, and the tier's benefits.
- **Staff page:**
  - Overview: points issued, counted, taken back and waiting; members by tier.
  - Members: each partner's points, tier and ledger.
  - Rules, Campaigns, Settings.
- **Portal Rewards page** (15.12, 16.11): available points, waiting points, tier and progress to the next, the campaigns open to it, and its points history.
- **Tests:**
  - rules: the order they win in, per unit and per value, minimum quantity, verified serial, partner kind, dates;
  - campaigns: multiplier and bonus, who it is for, dates, stopped;
  - once per unit and stage across the distributor and the dealer;
  - waiting until paid, and counted at dispatch with that setting;
  - returns by serial and by quantity;
  - a payment rejected after the points counted;
  - the running balance, tiers, adjustments by hand;
  - each partner sees only its own points;
  - who may see and change what.

**F2: gifts, redemptions and direct gifts** (13.5–13.7, 16.13) **(built).** Code: `backend/src/modules/rewards/gifts.js`, the figure in `partners/dashboard.js`; screens: Partner Rewards › Gifts (`frontend/src/features/rewards/GiftOrders.tsx`, `GiftCatalogue.tsx`), the portal's Rewards › Gifts and My gift orders (`frontend/src/features/portal/trade/RewardGifts.tsx`), the dashboard's "Gift requests waiting"; tests: `backend/tests/rewards-gifts.test.js` (6).
- **How it was built:**
  - A gift's stock is three counts: free to promise, promised to orders not yet dispatched, and given. Each change is a line of the stock log in the same transaction.
  - A request takes the points and the stock with conditional updates in one transaction. Two requests at once for the last points or the last unit: one goes through, the other is refused with what is left.
  - The ledger shows the points out at the request ("waiting for approval"); approval makes it final, and rejection or cancellation writes a "released" line that gives them back.
  - The company can cancel an approved order it cannot send, before dispatch: the points spent and the stock come back.
  - A gift for a higher tier shows to the partner, locked, so it sees what the next tier opens. Gifts for other kinds or other partners, out of their dates, or switched off are not shown.
  - Gifts cannot be asked for while the programme is off.
  - A direct gift can come from the stock of a gift no longer in the catalogue (a welcome kit kept for this) or be a named item. The partner sees it once approved.
  - The partner's history of a gift order names the company's steps, not the person.
  - The delivery address starts as the partner's customer record (its shipping address first) and can be changed on each order.
  - Gift photos are files with the purpose `rewards.gift`. Points, gifts and gift orders go with the billing data when the Super Admin deletes it; the programme's settings stay.
  - Endpoints: `GET|POST /rewards/gifts`, `PATCH /rewards/gifts/:id`, `GET|POST /rewards/gifts/:id/stock`, `GET /rewards/orders`, `GET /rewards/orders/:id`, `POST /rewards/orders/:id/approve|reject|cancel|dispatch|deliver`, `POST /rewards/direct-gifts`; portal `GET /portal/rewards/gifts`, `POST /portal/rewards/gifts/:id/redeem`, `GET /portal/rewards/orders`, `POST /portal/rewards/orders/:id/cancel|delivered`.
- **The gift catalogue:** name, description, picture, points needed, stock, for which partner kinds, a lowest tier, chosen partners only, from and to dates, on or off. The stock has its own log.
- **A redemption:**
  1. The partner picks a gift and where to send it.
  2. Its points and the stock are checked and reserved in one transaction, so two requests at once cannot overspend either.
  3. The Super Admin approves it, which makes the points deduction final, or rejects it with a reason, which releases the points and the stock.
  4. The gift is dispatched (carrier, tracking number).
  5. Delivery is confirmed, by the partner or by staff.
  - The partner can cancel while it is waiting. Every step is in its history.
- **A direct gift:** sent without points (festival, welcome kit, achievement, appreciation, anniversary, or another reason), from the gift stock or as a named item. It needs the Super Admin's approval, then is dispatched and delivered like a redemption.
- **Notices:** a redemption waiting goes to staff with `rewards.approve`; a dispatch goes to the partner. The Super Admin dashboard gets "Gift requests waiting", which phase D left out.
- **Portal:** the catalogue, with the points still needed for each gift, and My gift orders.

**F3: coupons** (13.8, 16.2, 16.12) **(built).** Code: `backend/src/modules/rewards/coupons.js`, the discount applied in `partners/trade.js` (sendFromCompany, sellToDealer, cancelTransfer) and carried by orders and returns in `partners/orders.js`; screens: Partner Rewards › Coupons (`frontend/src/features/rewards/CouponsTab.tsx`), the coupon box on Send stock (staff) and on a distributor's New sale (`CouponBox` in `frontend/src/features/partners/trade.tsx`), the coupon on a portal order (`Buying.tsx`), the portal's Rewards › Coupons (`frontend/src/features/portal/trade/RewardCoupons.tsx`), and the coupon and line discounts on a sale (`Detail.tsx`); tests: `backend/tests/rewards-coupons.test.js` (6).
- **How it was built:**
  - The server works out the discount, from the lines as billed; the forms ask it (`POST /rewards/coupons/check` for staff, `/portal/rewards/coupons/check` for a distributor, its own dealers only) and show the new total before the sale is made.
  - A percentage or an amount is spread over the lines it is for by their value (the parts add up exactly); a maximum discount holds it. Free units need the free product's line on the sale, so serial numbers are handled as usual; that many units come off at the bill's price.
  - On the company's sale the discount is the invoice line's own discount percentage (four decimals), so the invoice, its GST and the books carry it; the sale keeps the invoice's figures (a paisa either way from the coupon's). On a distributor's bill the line's value before GST is lowered and GST worked out on it.
  - Points (F1) are given on the value after the discount, as they are on the line's value before GST.
  - The use is counted with conditional updates in the sale's transaction: two sales at once for the last use, or for a partner's last one, cannot both have it. A sale cancelled before dispatch gives the use back.
  - A first-purchase coupon counts the buyer's sales from that seller that were not cancelled.
  - An order keeps the coupon its buyer picked (checked when the order is sent); the sale that fills the order applies it, unless the seller removes it.
  - A return is credited at the sale's discounted price: the return note keeps the line's discount percentage, and the company's credit note carries it.
  - Once running, a coupon's name, description, end date and limits can change; before it starts, everything but its code.
  - Coupons, their counts and uses go with the billing data when the Super Admin deletes it.
  - Not handled: an invoice cancelled from Billing itself (not by cancelling the sale) does not give the coupon's use back.
  - Endpoints: `GET|POST /rewards/coupons`, `PATCH /rewards/coupons/:id`, `POST /rewards/coupons/:id/stop`, `GET /rewards/coupons/:id/uses`, `POST /rewards/coupons/check`; portal `GET /portal/rewards/coupons`, `POST /portal/rewards/coupons/check`, `POST /portal/rewards/coupons/:id/agree|withdraw`; `couponCode` on `POST /partners/transfers`, `POST /portal/trade/sales` and `POST /portal/trade/orders`.
- **A coupon:** a code and name; a percentage off, a fixed amount off, or free units of a product.
- **Its conditions:** a minimum order value, a minimum quantity (bulk), first purchase only, and chosen products, brands or categories. It has a maximum discount, from and to dates, and usage limits in all and per partner.
- **Who may use it:** partner kinds, chosen partners, the dealers of one distributor, or a lowest tier.
- **Where it can be used:** with the company, with distributors, or both. A distributor's sales take a coupon only after that distributor has agreed to it in its portal: "the selected seller must agree to or be authorised for the promotion".
- **Using it:**
  - The seller enters the buyer's code on the sale, or the buyer picks it on its order.
  - The discount lowers the value before GST of the lines it applies to, so GST is charged on the lower value. It shows on the invoice.
  - One coupon per sale. The use is counted in the sale's own transaction, within its limits.
  - A cancelled sale gives the use back.
- **Portal:** My coupons: active, used, expired and coming. Each says whether it works with the company, the distributor, or both.

**F4: sales targets** (13.10, 15.13) **(built).** Code: `backend/src/modules/rewards/targets.js` (progress, closing, the job `rewards.targets`); screens: Partner Rewards › Targets (`frontend/src/features/rewards/TargetsTab.tsx`), the line on its Overview, and the portal's Rewards › Targets (`frontend/src/features/portal/trade/RewardTargets.tsx`); tests: `backend/tests/rewards-targets.test.js` (4).
- **How it was built:**
  - One target a partner; the form can give the same terms to several partners at once, one target each, and each is told.
  - Progress is worked out when it is read. A sale counts once dispatched, on its value before GST after any coupon; one billed but still packed shows as pending; accepted returns come off. End-customer sales are a dealer's retail bills, and for a distributor its dealers' bills while each was linked to it.
  - When the period ends (the job every 30 minutes, and before targets are read) it closes with that day's figure: reached gives its bonus points once, with a "target" ledger entry, in one transaction (two closing runs at once give it once); otherwise it is missed. The partner is told either way. Later sales do not change a closed target.
  - The bonus is given even while the points programme is paused: it was promised for the period. It does not count towards the tier.
  - Before it starts, a target's terms can change; once running, its name and description only. It can be cancelled with a reason, which the partner sees, and it then gives no bonus.
  - Targets go with the billing data when the Super Admin deletes it.
  - Endpoints: `GET|POST /rewards/targets`, `PATCH /rewards/targets/:id`, `POST /rewards/targets/:id/cancel`; portal `GET /portal/rewards/targets`. The overview gives `targets` (open now; reached and missed, ending in the period).
- **A target:** for one distributor or dealer, over a period, measured on one of:
  - purchase value;
  - purchase quantity;
  - downstream sales: a distributor's sales to its dealers;
  - end-customer sales: a dealer's sales to end customers, or for a distributor, its units that its dealers sold to end customers.
  - It can be held to chosen brands, categories or products.
- **The reward:** points. Progress is worked out as it happens. When the period ends, a target reached gives its bonus once (a target-bonus entry in the ledger) and the partner is told; a target not reached is marked missed.
- **Portal:** its targets, how far it has got, what is left and the reward.

**F5: gifts v2 and membership tiers** (owner's Partner Rewards brief, sections 5 and 7; decision D4) **(built).** Code: `backend/src/modules/rewards/tiers.js` (`tierOf`, `qualifyingOf`, `accountView`, `badgeOf`, `tierProblem`: re-exported from `engine.js`), `tier-watch.js` (the ₹ purchases total, tier-change notices, the tab's figures), `gifts.js` (cost, low stock, packing, courier link); screens: Partner Rewards › Membership tiers (`frontend/src/features/rewards/TiersTab.tsx`), the gift catalogue and gift orders, the portal's Rewards (tier badge, Being packed, tracking link); tests: `backend/tests/rewards-gifts-v2.test.js` (4), `backend/tests/rewards-tiers-v2.test.js` (6), `frontend/e2e/rewards-gifts-tiers.spec.ts` (1).
- **Gifts:**
  - **What a gift cost.** An optional `purchaseCost` (paise, each; at least ₹0.01; an empty cost is "not entered", never 0) on the gift. The catalogue shows cost and stock value (cost × units on hand and promised); the "Gift stock" report has Cost each and Stock value columns. Staff only: no portal response carries it (tested).
  - **Packed.** A gift order can be marked **Packed** between approved and dispatched (`POST /rewards/orders/:id/pack`, `rewards.manage`). It is optional: dispatch works from approved or packed, and cancel from either. The partner sees "Being packed" (and is told, for a redemption). A gift that goes with a sale is packed with the shipment, so packing it is refused. "To dispatch" counts approved and packed orders (`state=to_dispatch`; `state=open` lists every order not finished).
  - **Low stock.** An optional `lowStockAt` on the gift: people with `rewards.approve` get one notice when its free stock falls to that number or fewer (after a request, a direct gift, a gift with a sale, or stock taken out). It is armed again when stock rises above the level; setting the level on a gift already at or below it sends nothing.
  - **Tracking link.** `courierLink` (`partners/track.js`) gives the courier's own page for Blue Dart, Delhivery, DTDC, India Post, Xpressbees, FedEx, DHL and UPS (a deep link for FedEx, DHL and UPS); for any other carrier, or with no tracking number, the number is plain text. No link is ever made up.
  - **Not built (already covered):** "exclusive to distributors or dealers" (the gift's For), an availability period (From and To) and a complimentary gift (a direct gift from Gifts › Gift orders, or a gift with a sale) exist.
- **Membership tiers (D4):**
  - One list of tiers for everybody (`key`, `name`, `min` points, `minValue` ₹, `multiplier`, `benefits`), so a gift's or coupon's "lowest tier" means the same for distributors and dealers. Each tier can have its own `min`, `minValue` and `multiplier` for `distributor` and for `dealer`; what is left empty is the tier's own figure. Saved tiers need no migration: with no overrides everything works exactly as before (tested against a copy of the old code).
  - Every stage must start at 0 and climb tier by tier, in the same order (`tierProblem`, shown in plain words by the settings endpoint and the tab).
  - Tiers are reached on (`tierBasis`): `lifetime` (all points ever earned), `12m` (points in the last 12 months) or `purchases12m` (₹ purchases in the last 12 months before GST: the sales dispatched or received by the partner, from the company or from its distributor, less accepted returns and credited shortages, counted as the sales targets count them). The ₹ total is worked out by the job `rewards.tiers` every 15 minutes (and when the basis is changed) and kept on the partner's reward account (`purchases12m`, `purchasesAt`), not worked out on each request.
  - A partner moves down only when tiers are reached on the last 12 months (points or purchases) or when points are taken back. The tab says so.
  - **Notices.** The same job compares each partner's tier with the last one it was told (`tierKey`, `tierAt` on its account). A change, up or down, sends one in-app notice ("You are now a Gold member" / "Your tier is now Silver") and writes an audit line; a partner seen for the first time is noted silently; two runs at once send one notice. Saving new figures sends nothing by itself.
  - **Portal.** `GET /portal/rewards` sends the tiers of the partner's own stage and `badge` (name, "X member", multiplier, unit, next tier, what is left); the Rewards page shows the badge.
  - **Endpoints:** `GET /rewards/tiers` (`rewards.view`: each tier for distributors and dealers with its figures and members, who is within a quarter of the next tier, `canGoDown`); `PUT /rewards/settings` takes `tierBasis` and tiers with `minValue` (₹ in, paise stored), `distributor` and `dealer`; `POST /rewards/orders/:id/pack`.
  - **Screen.** Partner Rewards › Membership tiers: a card for each tier (distributors and dealers: starting figure, multiplier, members), who is close to the next tier, and the editor (moved out of Settings, which points to it).

**F6: the company's view: Overview, transaction history and the rewards reports** (owner's Partner Rewards brief, sections 1 and 11; packages A and J) **(built).** Code: `backend/src/modules/rewards/overview.js` (partner counts, points outstanding, issued and redeemed over all time, coupons running, the monthly series, the dashboard's two figures), `transactions.js` (the ledger's filter, its totals and the CSV file), `backend/src/modules/netreports/rewards.js` (four reports) and the Loyalty points report in `netreports/reports.js` (now also for one kind of partner); screens: Partner Rewards, with the tabs Overview, Reward points, Coupons, Gifts, Sales targets, Campaigns, Membership tiers, Redemption requests, Transactions, Reports and Settings (`RewardsPage.tsx`, `TabBar.tsx`, `PointsTab.tsx`, `RequestsTab.tsx`, `TransactionsTab.tsx`, `OverviewChart.tsx`, `ReportsTab.tsx`, `PointValue.tsx`), the Reports centre's new Kind of entry filter, and the main dashboard's "Outstanding reward points" and "Active coupons"; tests: `backend/tests/rewards-overview.test.js` (10), `backend/tests/rewards-reports.test.js` (7), on the shared world in `backend/tests/rewards-fixture.js`, and `frontend/e2e/rewards-staff.spec.ts` (1).
- **What the words mean** (one meaning on the Overview, the chart, the Loyalty report and the Points transactions report, and a test holds them together):
  - **Issued:** points earned on sales, target bonuses, and points added by hand (an entry above zero). **Redeemed:** points spent on gifts, less those given back when a request was rejected or cancelled (requests still waiting count). **Taken back:** points taken back on returns and cancelled invoices, and points taken by hand.
  - **Outstanding:** what partners hold now: available, waiting for payment, and reserved for gift requests. Redeemed over all time is the same as the partners' redeemed plus reserved.
  - **Active coupon:** not stopped, between its dates today (India's day), and not used up.
  - Months, days and dates are India's. An entry made at 11 pm on the 31st belongs to that month.
- **Overview:** `GET /rewards/overview` keeps every figure it had and adds `partners` (distributors and dealers: total, active, with points), `now.outstanding`, `allTime` (issued, redeemed) and `coupons.active`. `GET /rewards/overview/series?months=6|12` (`rewards.view`) gives issued, redeemed and taken back for each month, the current one counted so far. The screen has six tiles (Total distributors, Total dealers, Outstanding points, Redeemed points, Active coupons, Pending gift requests, each a link to where it is handled) and the chart "Monthly reward points activity": two lines with a legend and a tooltip, a 6 or 12 months choice, and a Table view of the same numbers. With nothing in the months it says so instead of drawing a flat chart.
- **Transactions:** `GET /rewards/ledger` (`rewards.view`) takes `partnerId`, `partnerKind`, `kind`, `direction` (in or out), `from`, `to`, `q` (partner name or code, text, reason, sale, order or return number, person), `page` and `limit`, and sends the points in and out over every matching line, not only the page shown. `GET /rewards/ledger/export` (`rewards.view` and `reports.export`) gives the same lines as a CSV file (date and time in India, partner, code, distributor or dealer, entry, points, points available after, what happened, reason, sale or order, return, done by, how it was decided). More than 5,000 lines are refused with what to narrow by, never cut short. A line is never edited: a mistake is put right by a new entry, and an entry by hand always shows its reason and who made it.
- **Rewards reports** (group Rewards in the Reports centre, `rewards.view`; the Reports tab lists them and opens the centre):
  - **Points transactions:** one line for every ledger entry, with the filters partner, kind of entry (new filter `entry`) and dates; at most 5,000 lines.
  - **Outstanding reward liability:** as of now, points by partner, with the kind, available, waiting, reserved and outstanding, and by distributors and dealers.
  - **Reward cost:** for a period and a partner: points issued (on sales, target bonuses, by hand) and redeemed, the coupon discounts (before GST; the Coupons report's figure) and the gifts sent (units and what they cost, from each gift's cost; units with no cost entered are counted apart). It has **no grand total**: a point is counted when it is issued, and points redeemed are part of the points issued, so adding the rows would count points twice.
  - **Campaign performance:** for each campaign that ran in the period: the partners it reached, units, the purchase value of the lines it applied to (before GST) and the points it gave. The points are the Campaigns tab's own figure; units and value are not added up, because a line two campaigns apply to is under each.
  - **Distributor rewards** and **Dealer rewards:** the Loyalty points report for one kind of partner (asking for the other kind's partner is refused).
  - **The value of a point:** the company's setting `pointValue` (Settings › Value of a point (₹); `PUT /rewards/settings` takes rupees from ₹0.01 to ₹1,000 and the page sends paise; an empty value clears it). Until it is set the reports show points only and say "Set the value of a point in Rewards settings to see rupees"; no rupee value is ever guessed.
  - The Loyalty points report's "Points issued" now leaves out points taken by hand, as the Overview does (it used to subtract them).
- **Tabs:** Overview, Reward points (Partners and their points, Point rules: the old Members and Point rules), Coupons, Gifts (Gift orders and Catalogue, as before), Sales targets, Campaigns, Membership tiers, Redemption requests (the gift orders on their own), Transactions, Reports (for those with `reports.view`) and Settings. The tab bar scrolls on a phone and its tabs are 44 px tall. The old `?tab=members` and `?tab=rules` open Reward points on that view; every other `?tab=` keeps its meaning.
- **Main dashboard:** `GET /partners/dashboard` sends `rewards: { outstanding, activeCoupons }` to those with `rewards.view`; the widgets "Outstanding reward points" and "Active coupons" (group Network) show them and only for those logins.
- **Not built, and why:** "Gift Dispatch & Tracking" as a menu entry of its own: packing, courier, tracking number and delivery are on the order itself under Redemption requests. A "rupee cost of the programme" as one figure: see Reward cost above.

### Phase G: finance and credit (brief sections 10 and 2.2, and 14.6, 15.7–15.9, 16.8–16.9 for the portals)

**What exists and stays as it is:** the company's receivables and payables with their aging (Billing › Insights), customer and vendor ledgers and statements, payments spread over several invoices, advances, cash and bank accounts and the money timeline, credit approvals to invoice beyond a limit, the vendor's credit account with the company's increase requests (VENDOR_SCM_PLAN phase 2), payment checks and bank-statement matching (phase B), and the due and overdue reminders (Mango AI rules "Invoice due soon", "Overdue payment", "Supplier bill due" and "Partner bill due", and the always-on partner reminder; see the G1 bullet on credit days). Phase G adds what joins them up, reusing the permissions that exist: `billing.view` to see, `billing.approve` to decide credit, `vendors.view` for the vendor side (as the vendor's own credit page).

**G1: credit accounts and credit increase requests** (10.2, 10.3, 15.7, 15.9, 16.8, 19.1) **(built).** Code: `backend/src/modules/finance/` (`credit.js` the accounts, requests and decisions; `history.js` the amendment history, written from `billing-plus/parties.js` setProfile and updateVendor, `partners/portal.js` setDealerTerms, `partners/network.js` addLink and updateLink, and `procure/credit.js` decideCreditRequest); screens: Finance & Credit (`frontend/src/features/finance/`: Credit accounts, Credit requests, Credit history), the portal's Credit for distributors and dealers (`frontend/src/features/portal/trade/Credit.tsx`), a "why" on the billing terms and the distributor's dealer terms; tests: `backend/tests/finance-credit.test.js` (5).
- **One page of every credit account:**
  - Each buyer-seller relationship is its own account: a vendor's to the company, the company's to each distributor and dealer, and each distributor's to each of its dealers.
  - Each account shows its limit, what is used and available, the utilisation, what is overdue, the credit days, and a pending request. Filters: over the limit, near it (80% or more), overdue.
  - A distributor's accounts with its dealers stay in its own ledger. The distributor sets them in its portal; the Super Admin sees them and, as the owner of the network, can change the terms of a link too (below).
  - **Kept by the Super Admin on this one page (1 January 2027).** The owner has many vendors, distributors and dealers and keeps the credit of all of them here, so each row has a pencil (`frontend/src/features/finance/AccountsTab.tsx`):
    - a distributor or dealer the company gives credit to: its billing terms (limit, days, what the limit counts, the overdue stop; needs the right to edit customers and approve credit);
    - a distributor's credit to one of its dealers: the terms of that link, with a reason that the history keeps (`partners/LinkTerms.tsx`, PATCH /partners/links/:id, the Super Admin only; ending a link stays on the partner's sheet);
    - a vendor: its days to pay and, when it has no portal login, its limit (`finance/VendorTerms.tsx`, PATCH /billing/vendors/:id, needs vendors.edit). A vendor with a login decides its own limit (decision 3 of VENDOR_SCM_PLAN): the limit is shown, not editable, and **Ask for more credit** sends the request the vendor approves.
  - The Partners page shows the same terms where the partners are listed: **Our credit** on each distributor and dealer (limit, days, what is left; a dealer with no limit says it pays in full) and **Their credit** on each vendor with a login (limit, the company default marked as such, days). The figures come from the same balances as this page (`partners/network.js` adds the limit's period; `partners/service.js` listVendorPartners adds the vendor's limit and days). Tests: `backend/tests/partners.test.js` (the last describe), `frontend/e2e/credit-maintain.spec.ts`.
  - **The same words on every screen (reviewed in a browser, 2 January 2027).** The days are said one way (`daysToPay` in `finance/words.ts`): "30 days to pay", and "No credit days set" for none (the words on the vendor's own page), never "0 days to pay". A distributor or dealer whose billing terms have no days of its own is dated with the company's default (`creditDaysFor`), so the account and the partner carry those days and say "the company default" (`days` + `daysIsDefault` on a credit account, `creditDays` + `creditDaysIsDefault` on a partner; the portal's own account too). A vendor's limit that is the company's default is marked on both pages. A dealer with no limit reads "No credit · Pays in full" on the list and on its sheet. Where a pencil opens a dialog (and the history sheet opens from a button), closing it gives the keyboard back to that button; Enter in a box saves; Save waits until something has changed; a long unbroken name wraps in the title instead of running out of the dialog. A limit refused because the vendor was given a login while the dialog was open says what to press (Ask for more credit) and the dialog locks the limit. Tests: the last five tests of `frontend/e2e/credit-maintain.spec.ts`, the last test of `backend/tests/partners.test.js`.
  - **Reviewed for who may change what, and for the figures (2 January 2027).** A row of Credit accounts says whether its pencil shows (`canEdit`, worked out in `finance/credit.js` withEditRights with the rules of the save behind it): a partner's billing terms need `customers.edit` and `billing.approve` and a customer record the reader can open, so someone held to a branch has no pencil on another branch's partner (the server says not found); a link is the Super Admin's while it goes on; a vendor needs `vendors.edit`. A partner's sheet says the same for its **Our credit terms** button (`canEditTerms`). The terms of a link that has ended stay as they were (409 until it is opened again, with its new terms in the same save), and the audit row of a link save names the two partners and what changed. A vendor's history holds the limit in force (its own, else the company's default), as a decided request does. Every overdue figure of a distributor or dealer is one count of all its overdue invoices (`overdueByCustomer` in `billing-plus/balances.js`), not the first 50, on Credit accounts, the partner list, the partner's own Credit page and the credit check made when an invoice is raised (there the count and the money are the whole company's, so bills written in another branch still stop a new invoice for someone held to one branch; the bills it names are the ones that person may open); the orders a vendor account counts as committed are the whole company's, whichever branch is viewed. A **monthly** limit counts what was bought on credit in every branch (`creditBought` in `billing-plus/monthly-credit.js` reads with `allBranches`): Credit accounts, the partner list and sheet, and the check made when the next invoice is raised give the same figure to the Super Admin, to the Super Admin viewing one branch and to someone held to another branch (before, they saw only their own branch's bills, so a partner could go over the company's limit through a branch). Asking a vendor that is another company's, or archived, for more credit is "not found". A vendor archived after it was given a login shows a dash as its credit on Partners. In the partner's own history the company is named as the one who changed a limit, never which of its staff; the reason a member of staff types for a change by hand stays on the staff side (a request's decision note, the reason a distributor gives for its dealer's terms, and what the system wrote are the partner's to read). Tests: `backend/tests/credit-maintain.test.js` (24), the last two tests of `frontend/e2e/credit-maintain.spec.ts` (a login held to one branch; the dealer's own Credit page).
- **Credit days are 30 at most, and bills are reminded before they fall due (2 January 2027).** The owner asked that nobody is given more than 30 days to pay, and that the buyer is reminded before the 30 days end. Tests: `backend/tests/credit-days-cap.test.js` (25) and `due-reminders.test.js` (23); `frontend/e2e/credit-days-cap.spec.ts` (10).
  - **The cap.** A number of credit days is a whole number from 0 to 30 wherever one is typed, stored or defaulted: a vendor's (`Vendor.creditDays`), a customer's billing terms (`BillingProfile`), a distributor's or dealer's terms and a distributor's terms for its dealers (`TradeLink`, its dealer requests, the reassign route), the Billing setting `credit.defaultDays`, a purchase order's `creditDays` and a vendor's quote, and the CSV and Old Data imports (a row over 30 is refused in the preview with the same words). The server answers 422 on the field (`creditDays`, or `credit.defaultDays`): **"Credit days can be 30 at most."** for 31 or more, and "Credit days must be a whole number from 0 to 30." for -1, 30.5 or text. One helper holds the limit (`backend/src/utils/creditDays.js`: `MAX_CREDIT_DAYS`, the words, `clampCreditDays`, the India-time day helpers), and every model carries a Mongoose check that judges a value only when it is new or changed, so nothing is written over 30 around the validators and an order or quote issued before the rule can still be received, billed or cancelled. The default for a new distributor or dealer link stays 30. The screens do not let more than 30 be typed (45 becomes 30 in the box) and say **Up to 30 days** (`frontend/src/lib/credit.ts`).
  - **A due date typed by a person.** On an invoice or a pro forma (`POST /billing/docs`, `PATCH /billing/docs/:id`, and the company's sale to a partner, which goes through the same code) the due date is at most 30 calendar days (India time) after the document date, else 422 `dueDate`: **"The due date can be at most 30 days after the invoice date."** It is checked only when a date is given and is new or on another day than the stored one, so an old invoice with a longer date can still be saved, paid, cancelled, printed and credited. A quotation's "valid until" and a vendor's purchase bill are not held to it (the bill is the vendor's own paper; only the vendor's default days are capped). A distributor's sale to its dealer has no typed date: it falls due after the link's days. The invoice editor's calendar stops at the 30th day, and a longer date typed by hand is never changed for the person: the server's words show under the box.
  - **The code that works out a due date also clamps** (`creditDaysFor`, the vendor bill from the vendor's days or an order's, the distributor-to-dealer sale, accepting a dealer request), so stored data that was never cut can never give a later date.
  - **What was stored before.** At server start `limitCreditDays()` (`services/migrations.service.js`, called from `server.js` after `upgradeTenantRoles`, wrapped so it cannot stop the server) brings every vendor (deleted ones too), customer billing profile, link (active and ended), waiting dealer request and the Billing default above 30 down to 30. It reads only the rows over 30 and claims each by its old value, so a second start, or two servers starting together, change and write nothing twice. Each vendor, customer and link gets a Credit history entry with the reason **"Credit days are limited to 30 days"** and no person's name, each company one audit row (`credit.days_limited`, by "System"), and the dealer of each active link that changed is told once in its portal ("Credit period limited to 30 days": "The company now allows at most 30 days to pay. Your credit period is now 30 days."). Invoices, purchase orders, bills, quotes and transfers already issued are never rewritten. A vendor is not told.
  - **Reminders before the due date** (in-app notices and the web push that goes with them only: never email, SMS or WhatsApp). `backend/src/utils/dueReminders.js` holds the ladder: **7, 3 and 1 day before the due date, on the due date, then every week while the bill stays unpaid**, in calendar days in India time, each step once per bill and due date (a bill in the 7-day window when it is made is reminded at the next run; a job that missed days sends only the step the bill has reached; a moved due date starts its own steps). A bill with nothing left to pay (paid, fully credited, cancelled) is never reminded; a part-paid one is, for what is left. The titles read Due soon, Due tomorrow, Due today and Overdue. The always-on job `partners.dues` (every 6 hours, `partners/dues.js`) reminds a buyer's portal logins about the company's invoices to a distributor or dealer and a distributor's sales to its dealer, and stays out of the way while the rule "Partner bill due" is on and able to run (Mango not paused, the finance agent above level 0, the person who switched it on still allowed to see billing); while the rule cannot run, this job reminds, so the partners are never left without one. It reads the latest due dates first (500 bills), so a long list of old overdue bills cannot hide the ones about to fall due.
  - **Three Mango AI rules** (Mango AI › Rules, off until the Super Admin switches them on; `modules/rules/catalog.js`), each with the setting **First reminder (days before the due date)**, 7 by default, 0 to 30 (refused above 30); the later steps are the ladder values below it (10 gives 10, 7, 3, 1 and the due date): **Partner bill due** (`partner_bill_due`: the same notices to the buyer's portal logins, and to the seller of a distributor's sale too; it replaces the always-on job), **Supplier bill due** (`vendor_bill_due`: the people who pay vendors, and every week while it is overdue) and the new **Invoice due soon** (`invoice_due_soon`: an invoice to a customer of any kind, partners included; it tells the people who record payments and the person who made the invoice, with the permission and branch scope of "Overdue payment"; it only tells and makes no to-do; once the invoice is late "Overdue payment" asks for the money). Their claims outlive the longest step (the always-on job's 120 days, the rules' 90 days). The `RULE_LABEL` list in `frontend/src/features/mango/labels.ts` names the new rule.
  - **The words:** the Helper (staff: "Who is reminded, and when" and the credit, invoice, purchase and Send stock stages; distributor and dealer: "Bill reminders" and their credit stages; vendor: credit and bills; customer: bills), the help articles "Set the days a customer or vendor has to pay" and "Reminders before a bill falls due" (and the invoice article), and the note under Finance & Credit › Aging that names the four rules.

- **Credit increase requests:**
  - A distributor asks the company; a dealer asks its distributor or the company.
  - The request gives the additional amount, the reason and supporting documents; the outstanding balance at the time is recorded with it.
  - Only the provider decides: approve, approve in part (the limit it gives) or reject, with a note. The company decides with `billing.approve`; a distributor decides in its portal. The limit changes in the same transaction as the decision.
  - The requester can withdraw a request while it waits. There is one pending request per account.
  - Notices: the provider is told of a request, and the requester of the decision.
- **Amendment history:** every change of a limit or credit days (by a request, or set by hand on the customer's credit terms or the distributor's dealer terms) is kept with who made it, when, the old and new figures, and why.
- **Portal:** My credit accounts, giving each supplier's limit, used and available credit, what is overdue, requests and their answers. A distributor also sees its dealers' requests to decide.
- **Decisions made while building it:**
  - The accounts stay where they were: the company's credit on the partner's customer billing terms, the distributor's on the dealer link, the vendor's on the vendor. The figures are the ones those pages show (a vendor's used credit counts what is ordered on credit and not billed yet).
  - **A vendor's limit binds, and has a company default.** The vendor account is the one of these accounts that is a hard limit on the company's own buying: an order on credit or a bill that would take what the company owes that vendor past its limit is refused (VENDOR_SCM_PLAN decision 4), not only flagged. A vendor with no limit of its own has the company's default (Billing → Settings, ₹5,00,000 to start), so this page lists such a vendor with that limit, marked as the default, and a vendor is no longer left out for having no limit of its own while a default exists. Its limit is the same one the order and bill screens, the vendor's window and the vendor's portal show. The decision on a request for more credit works as above (only from the limit it was asked from); for a vendor with no limit of its own the request remembers that, and approving it is refused (409) when the limit in force is no longer the one it was asked from, whether the vendor has set a limit of its own meanwhile or the company has moved its default (an approval "from 5,00,000 to 6,00,000" must never leave a vendor below the 8,00,000 now in force): the company withdraws the request and asks again from where it stands.
  - A limit of 0 means no limit, so an account with none has nothing to raise: a request is refused until a limit is set.
  - A request is decided only against the limit it was asked from. If the limit changed meanwhile (by hand, or by another decision), approving it is refused: the provider rejects it and the partner asks again from the new limit.
  - Rejecting needs a note, which the partner sees. The partner sees the company as the decider, never which staff member.
  - A distributor-dealer link that has ended stays listed while the dealer still owes on it.
  - The history starts with the first change after G1: the first terms of a new link or customer are not a change. A change by hand whose history fails to save is still made (it is in the audit log) and the failure is logged.

**G2: finance dashboard and aging** (10.1, 10.5, 10.8) **(built).** Code: `backend/src/modules/finance/dashboard.js` and `aging.js`; screens: Finance & Credit › Dashboard and Aging (`frontend/src/features/finance/DashboardTab.tsx`, `AgingTab.tsx`); tests: `backend/tests/finance-aging.test.js` (4).
- **Dashboard, for a period:**
  - What is owed to the company and what it owes, overdue on both sides, collections and payments made, and advances held either way.
  - Credit utilisation of the company's accounts given and taken, and settlements pending (payment checks waiting, vendor and partner notes to approve).
  - Bank reconciliation: the last statement matched, with the payments not found in it.
  - The network's own receivables (distributors' from their dealers), shown apart.
- **Aging:** by party, for receivables, payables and the network, in the buckets not due, 1–30, 31–60, 61–90 and 90+ days past due, with totals.
  - Each row opens the party's statement, and the most overdue come first.
  - A row can be given to a person as a collection to-do. Reminders stay with Automation, and the page links there.
  - The list exports as CSV.
- **Decisions made while building it:**
  - The buckets count days past the due date; a bill with no due date ages from its date, as Billing › Insights does.
  - Aging is by unpaid bill. The receivables and payables rows also give the ledger balance, which counts advances and the opening balance, so a party that paid on account shows both.
  - "Owed to you" and "you owe" on the dashboard are the ledger balances (positive ones); advances held are the negative ones, either way.
  - Credit used is of the accounts with a limit; accounts with none are counted apart.
  - Bank reconciliation is the last statement uploaded: lines matched, credits not matched, and receipts other than cash in its dates that no line was matched to. It is shown to those who verify payments (`payments.verify`), as are the payment checks waiting.
  - Each block follows the page it comes from: payables and money paid need `purchases.view`, vendor credit `vendors.view`.

**G3: action centre** (2.2) **(built).** Code: `backend/src/modules/finance/actions.js` (the sources, the list, giving, deciding) and the ActionItem model in `model.js`; screens: Action centre (`frontend/src/features/actions/`, in the menu next to the dashboard, with a badge of the items given to you), linked from Finance & Credit › Dashboard; tests: `backend/tests/finance-actions.test.js` (5).
- **One page of everything waiting on the company, from the sources the person may see:**
  - purchase requests and vendor quotations to decide;
  - credit increase requests and credit approvals;
  - dealers registered by distributors;
  - shortage and damage claims, and returns from partners;
  - partner orders to send, and overdue invoices;
  - gift requests, payment checks, warranty claims, and vendor notes to approve.
- **Each item:** can be assigned to a person, given a priority, a due date and remarks. Simple decisions (a credit request, a credit approval, a gift request, a payment check) can be approved or rejected there; the rest open their own page.
- Counts by source show at the top; a person sees the items given to them.
- **Decisions made while building it:**
  - Each item is the record itself, waiting for as long as that record is (a purchase request pending, a payment check waiting or flagged, an invoice unpaid past its due date…). The centre only adds who it is given to, the priority, the due date and remarks, so nothing is copied and nothing goes stale: when the record is dealt with anywhere, it leaves the list.
  - Each kind of item has the permission of its own page: to see it (`purchases.view`, `billing.view`, `customers.view`, `rewards.view`, `payments.verify`, `warranty.view`), and to act on it (give it to someone, set its priority and due date, decide it). Anyone who sees it may add a remark. A person who sees none of the kinds does not open the centre. Branch-filed records follow the branch open, as on their pages.
  - It can be given only to a person of the company who can see that kind of item, and in its branch if they are held to one. They are told.
  - Decided in the centre: a credit increase request (approve, approve part, reject), a credit approval, a purchase request, a gift request (approve or reject) and a payment check (verify or reject). These run the code of their own page, so the rules, notices and audit are the same; rejecting needs a reason. The rest (vendor quotations, claims, returns, partner orders, warranty claims, vendor notes, overdue invoices) open their own page, where the whole record is.
  - A dealer a distributor registered has no approval state (phase A lets the distributor add it at once), so it waits here until someone marks it reviewed.
  - Overdue invoices are those unpaid after their due date, one item per invoice. Each kind lists its oldest 200; the count is always the whole number, and the page says when a kind has more.

### Phase H: prices, downstream sales, warehouses and reports (brief sections 6.3, 9.1, 9.5, 5.1 and 5.5–5.7, 18 and 15.14; VENDOR_SCM_PLAN phase 8's reports)

**What exists and stays as it is:** the product's list price (`Product.price`) and purchase price; the Price List page (the company's price list file, for reading); sales to partners and a distributor's sales to its dealers, with the price typed on each line or the list price; the company's stock as one figure per product, changed only through stock moves (`services/stock.service.js`) by bills, purchase bills, job materials and adjustments; partners' stock (`StockBalance`); the serial register; goods receipts with inspection and quarantine (phase E1); Billing › Reports; vendor sales-through (phase E3). Phase H adds to them.

**H1: price lists** (6.3, 9.1 "apply the appropriate price list", 7.2, 16.1) **(built).** Code: `backend/src/modules/pricing/` (`engine.js` which price a sale gets; `service.js` the lists), applied in `partners/trade.js` (sendFromCompany, sellToDealer) and the portal catalogue (`partners/portal.js`); screens: Partner prices (`frontend/src/features/pricing/`: the lists, Check a price), the portal's Dealer prices for distributors (`portal/trade/DealerPrices.tsx`), "Your price" in the portal catalogue, the list a price came from on both sale forms; tests: `backend/tests/pricing.test.js` (2).
- **The company's price lists:** for distributors, for dealers buying from the company, or for one partner. A list is standard, or a campaign with a start and an end date.
  - Each line gives a price for one product, or a discount off the list price for a brand, a category, or a brand and model.
  - Each line can have quantity slabs (from N units, this price or this discount).
- **A distributor's own dealer prices:** the distributor keeps its own lists for all its dealers or for one of them, in its portal, the same way. The company sees them; other partners never do.
- **Which price a sale gets:** every list of the seller that applies to the buyer, the product, the quantity and the date is looked at, and the lowest price wins. The sale line says which list it came from. With no list, the company's sale takes the list price as today, and a distributor types its price as today. A price typed on the line is kept: the list only fills it in.
- **Portal:** the catalogue shows the partner its own price from each of its suppliers (the company, and its distributor for a dealer), with its slabs. A dealer never sees another distributor's prices, nor another partner's own list.
- **Access:** a new permission `pricing.view` / `pricing.manage` (Super Admin by default).
- **Decisions made while building it:**
  - The lowest price wins when several lists apply. In one list, a product's own line comes before its brand's, and a brand's before its category's. The slab is the one with the largest minimum the quantity reaches.
  - A discount is off the product's list price (`Product.price`), for the company's lists and a distributor's alike.
  - "Dealers" on a company list means dealers buying from the company directly. A distributor's dealers get its own prices from it.
  - The sale form fills each price from the lists for the buyer and the quantity, and says which list. A price changed by hand is kept and marked typed. The server works the price out again and notes the list on the sale line when the price is the list's.
  - A list can be switched off without deleting it. Deleting a list leaves the sales made with it as they are.
  - The partner is given the price worked out for itself, never a list: the lists are read on the server. A distributor reads and changes only its own; staff see a distributor's and do not change them.
  - Invoices made in Billing for a partner keep the product's price as today. The lists apply to the sales in the partner network (Partners › Send stock, and the distributor's bills to its dealers).

**H2: downstream sales monitoring** (9.5, 9.6) **(built).** Code: `backend/src/modules/partners/downstream.js` (`/partners/downstream`, `/products`, `/bills`, `/retail`, `/stock/:id`); screen: Partners › Downstream sales (`frontend/src/features/partners/Downstream.tsx`); tests: `backend/tests/downstream.test.js` (3).
- **For a period, a product or brand, and one distributor or all:** what the company sold to each distributor; what each distributor sold to each of its dealers; what each dealer sold to end customers; and what each still holds. The totals: at distributors, at dealers, sold to end customers.
- **Drill-down from each step:** the distributor's bills to each dealer, the dealer's bills to end customers, the serial numbers in each sale, prices, discounts and payments, and the stock left with each partner.
- Only what is recorded in MangoFlo is shown, and the page says so. Access: `billing.view`.
- **Decisions made while building it:**
  - A sale counts once it is dispatched (dispatched or received), on its date. A packed sale is only stock kept for it, and a cancelled one never happened. What is dispatched and not yet received shows as on the way.
  - Quantities are units and values are before GST, after any coupon discount. Returns accepted in the period show beside the figures and are not taken off them, so the sales stay as billed.
  - Goods can be a product, a brand or a category (matched without case). A dealer appears under each distributor it is linked to, or bought from in the period. A dealer that bought from the company and has no distributor is listed apart.
  - What a partner holds is its stock now, whatever the period. The drill-down lists its serial numbers in stock.

**H3: warehouses, transfers and stock audits** (5.1, 5.5–5.7) **(built).**
- **Warehouses:**
  - Each has a name and code, location, branch, manager, capacity, status, and its racks, shelves and bins.
  - The list shows each warehouse's stock quantity and value (at purchase price).
- **How the stock is split:** the company's stock stays one figure per product, as today. One warehouse is the main one. The other warehouses hold what was moved into them by transfers and audits, and the main warehouse holds the rest.
  - Every flow that changes stock today (bills, purchase bills, job materials, adjustments, sales to partners) keeps changing the main warehouse, so nothing that works today changes.
  - A serial number in the company's stock records the warehouse and bin it is in.
- **Inventory overview:** stock by brand, product, model and warehouse, and by status:
  - available, reserved (packed for a partner), in transit (on a transfer);
  - under inspection, quarantined, damaged, returned;
  - missing (found short on a transfer or an audit), and sold (out with partners and customers).
- **Stock transfers** between the company's warehouses:
  - Pick the source and destination, and scan or list the products.
  - A transfer document is numbered. A supervisor approves the dispatch, and the destination confirms what arrived.
  - A shortage stays open until it is found (received later) or written off (a stock adjustment, approved).
  - A transfer makes no sale, gives no points and starts no warranty.
- **Stock audits** of a warehouse (all of it, a brand or a category):
  - The expected figures are taken when counting starts. The physical count and serial scans are entered, and the excess, the shortage and the missing or extra serial numbers are worked out.
  - The counter submits. A supervisor, never the counter, approves the adjustments; each is a stock move. The audit report can be printed and exported.
- **Access:** `inventory.view` sees warehouses, stock, transfers and audits; `inventory.adjust` makes transfers and counts; a new `inventory.approve` approves dispatches, write-offs and audit adjustments and sets up warehouses.
- **Built.** Code: `backend/src/modules/stores/` (`split.js` how the stock is split, `warehouses.js`, `transfers.js`, `audits.js`); the stock service tells it of every move (`followStockMoves` in `services/stock.service.js`); screen: Warehouses (`frontend/src/features/warehouses/`: Inventory, Warehouses, Transfers, Stock audits); tests: `backend/tests/stores.test.js` (6). Permission catalogue version 17.
- **Decisions made while building it:**
  - The main warehouse is made the first time warehouses are opened, with the code MAIN. It is always active. Another warehouse can be made inactive only when it holds nothing and has no open transfer. Warehouses are never deleted.
  - Bills, purchases, job materials, adjustments and sales to partners take from the main warehouse, as they took from the one stock figure. When one takes more than the main warehouse holds, the rest comes off the other warehouses, largest first, and each warehouse's history shows it as taken by that bill. A serial-numbered unit the company sends out from another warehouse takes its count from that warehouse.
  - Asking for a transfer moves nothing. A supervisor approves and dispatches it, and the stock is checked again then. What is dispatched is on the way, in no warehouse, until the destination confirms it. Whatever did not arrive is short. It can be found later, by whoever receives, or written off by a supervisor with a reason, as a stock adjustment. The transfer closes when nothing is short.
  - A transfer moves serial numbers with it. A unit on the way, or missing, cannot be sold or sent until it is found. Only a write-off changes the company's stock.
  - An audit takes what each product should hold when counting starts. Products found that were not expected can be added. Every product must be counted (0 for one not found) before it is submitted. One warehouse has one open audit at a time.
  - Whoever started, counted or submitted an audit cannot approve it. Approving makes each product's difference a stock adjustment (counted less expected), at the purchase price taken when counting started. Serial numbers expected and not scanned are marked missing. A unit of the company's scanned here that was recorded in another warehouse is moved here: the stock stays the same, and that warehouse gives it. The result shows how much the stock changed.
  - The overview counts units for the states only serial numbers can tell (under inspection, quarantined, damaged, returned, sold). Available, reserved, in transit and missing are quantities. Reserved is the company's sales packed and not yet dispatched. Damaged is units sent back to the vendor as damaged; units found damaged on receipt are quarantined.
  - A person held to a branch sees and works with the warehouses of that branch only.
  - The audit report is printed from the page and exported as CSV or Excel (`reports.export`). In CSV files a negative number is no longer written as text.

**H4: the reports centre** (18, 15.14; VENDOR_SCM_PLAN phase 8's reports) **(built).** Code: `backend/src/modules/netreports/` (`reports.js` the twenty staff reports at `/network-reports`, `portal.js` a partner's own at `/portal/trade/business-reports`, `kit.js` the shared shape and the CSV and Excel files); screens: Reports centre (`frontend/src/features/netreports/`) and the portal's Reports (`portal/trade/Reports.tsx`); tests: `backend/tests/netreports.test.js` (6).
- **One page of the brief's 20 network reports:**
  - vendor purchases; sales to distributors; direct dealer sales; distributor-to-dealer sales; end-customer sales;
  - serial number movement; channel inventory; stock aging;
  - credit utilisation; payables; receivables; profitability;
  - missing products; damaged products; warranty; service;
  - loyalty; gifts; coupons; sales targets.
- **Every report** has date, partner and product (brand, category) filters, CSV and Excel export, and a printable view. Each is held to the permission of the page its data comes from, and export also needs `reports.export`.
- **The distributor's own reports in its portal:** purchases, dealer sales, product stock, credit utilisation, outstanding collections, product movement, returns, rewards. Its own records only.
- **Decisions made while building it:**
  - Every report has the same shape as a Billing report (columns, rows, totals), with headline figures above it, section headings, subtotals, and for some a second table (profitability by product, warranty claims, gift stock, each coupon use, a partner's gifts). Each takes only the filters it can use. The five that show how things stand now (channel inventory, stock aging, credit, payables, receivables) take no period and say "as of" the day.
  - Permissions: reports.view to open the page, and each report the permission of the page its figures come from. Vendor purchases and payables need purchases.view. Stock aging, missing and damaged need inventory.view, and channel inventory needs inventory.view and billing.view. Warranty needs warranty.view and service needs services.view. The four rewards reports need rewards.view. Serial number movement needs billing.view or warranty.view. The other sales and money reports need billing.view. Vendors' shortage and damage claims are shown only to those with purchases.view. The list shows only what a person may open. A CSV or Excel file also needs reports.export.
  - Sales count from dispatch, values are before GST, and returns accepted in the period are shown beside the sales and netted in their own column, as in H2. For a distributor, end-customer sales are its dealers' retail bills, those it supplies now or did before.
  - Profitability is the company's invoices less its credit notes to its distributors and dealers, against the purchase price kept on each line when it was billed (the product's purchase price today where none was). What partners make on their own sales is not known to MangoFlo.
  - Stock aging is the company's own stock now, first in, first out. Partners' stock is in channel inventory. Receivables are the partners' only, plus each distributor's dealers. Every other customer is in Finance › Aging.
  - The service report matches tickets on the product written on them, because a ticket names its product in words. Serial number movement shows the latest 3,000 events, and says so when there are more.
  - Excel files have a sheet for each table. In CSV files money is a number of rupees, and a second table follows after an empty line and its title.
  - In the portal, a dealer has the same reports where they apply: retail sales in place of dealer sales, and its customers' unpaid retail bills as its outstanding collections. A partner may print and export its own reports. The other side it can choose is only one it deals with, and it never sees another partner's figures or the company's costs.

### Phase I: end customers, partner staff, conversations, two-factor sign-in and the 4-month warranty rule (brief sections 17, 19, 20 and 12.2–12.6)

**What exists and stays as it is:**
- Warranty policies by product, category and brand, with the company's rule: Option A, the default.
- The daily warranty start job, and dealers' and distributors' warranty claims.
- The vendor's warranty on received units (phase E4).
- The customer list across the network (phase C `Contact`), with consent per channel and purpose.
- The SMS and email channels, used only when set up.
- Staff roles, sessions and login history, the audit log and portal logins made by staff.
- Notices to staff and partners.

Phase I adds to them, in five parts, each committed on its own.

**I1: the brief's warranty rule** (12.2, 12.3, 12.6) **(built).** Code: `backend/src/modules/partners/common.js` (setGrace, startWarranty, warrantyState), `trade.js` (receiveTransfer), `warranty.js` (activateDue, the policy's audit text), `rules/catalog.js` (the reminder before a warranty starts), `outreach/contacts.js` (a scheduled end in the customer list); screens: the policy editor and the staff serial panel in Partners, the portal's serial look-up; tests: `backend/tests/warranty-rule.test.js` (7).
- **A new start option on a warranty policy:** "4 calendar months after the dealer's purchase". The months are counted from the date of the sale to the dealer, from its distributor or directly from the company. The warranty starts when they end, whether or not the unit was sold to an end customer before then. A retail sale does not move the start (decision 6).
- **Option A stays the default.** The Super Admin chooses the new option on a policy.
- **The daily start job** also starts these units, whatever they are now: in a dealer's stock, sold, or with service.
- **A scheduled warranty:** the start and end dates are known before it starts. Serial look-ups show, for staff, partners and (I4) customers:
  - the product;
  - the warranty status, and how far the grace period has gone;
  - the scheduled start, the expiry and the time left;
  - whether the unit can be serviced.
- **Claims during the countdown** are allowed and go to the selling partner (decision 7).
- **The manufacturer's warranty** (the vendor's, phase E4) stays tracked apart from the company's (12.6).
- **Decisions made while building it:**
  - The rule is a third start option, `dealer_purchase`, beside Option A and "at the sale only", on the company default or on a brand, category or product. Its months are the policy's grace months (4 by default), and 0 means the day of the purchase.
  - The months count from the date on the sale to the dealer, so a distributor's sale dated back counts from that date. A distributor's own stock has no countdown: only a dealer's purchase counts. A unit passed to another dealer later counts from that dealer's purchase, as Option A does.
  - A purchase dated back further than the months starts its warranty when the dealer receives the unit, on the day the months ended. Otherwise the 6-hourly job starts it on its day, whether the unit is in stock, sold, with service or on its way back. The dealer is told once per run, with how many were already sold.
  - A retail sale before the day leaves the warranty scheduled: no start event, and the bill shows the scheduled dates. A sale after the day keeps the start it had.
  - Every serial look-up gives the same facts: the state (scheduled, grace, not started, active, expired or none), the start and end (for a scheduled warranty, before it starts; for Option A, the latest it can end), the days left of the grace period or of the warranty, and whether a claim can be raised. Only an expired warranty, or none, cannot be claimed. The customer list keeps the scheduled end, so its warranty filters and follow-ups see it.
  - The reminder before a warranty starts in a dealer's stock covers the new rule too, and tells the dealer it starts whether the units are sold or not.

**I2: two-factor sign-in** (20.3) **(built).** Code: `backend/src/utils/totp.js` (the codes, RFC 6238), `backend/src/services/twofactor.service.js` and `twofactor.policy.js`, `auth.service.js` (login, loginCode), `middleware/auth.js` and `routes/index.js` (the set-up gate), `realtime/socket.js`; screens: the code step on the sign-in page, Two-factor sign-in on the staff and portal profiles, the set-up page when it is required, Sign-in security in Settings, the reset on Team and on partners' portal logins, the method in Login activity (`frontend/src/features/auth/TwoFactor.tsx`); tests: `backend/tests/two-factor.test.js` (10).
- **An authenticator app code (TOTP),** which needs no message provider:
  - set up with a QR code or the key, and confirmed with a code;
  - ten one-time recovery codes;
  - asked for after the password at every sign-in;
  - turned off with the password and a code.
- **A company security setting:** require two-factor for no one, for Super Admins, for all staff, or for everyone including partner logins. Anyone required who has not set it up can only set it up after signing in.
- **A Super Admin can reset a staff member's two-factor.** It is audited.
- **Wrong codes** count towards the account lock, and login history records the second step.
- **Decisions made while building it:**
  - The codes are the standard time-based kind (30-second steps, 6 digits, SHA-1), so any authenticator app works: Google Authenticator, Microsoft Authenticator, Authy and others. A code from one step either side of now is taken, for phones whose clock is a little off. Each code is used once: a code at or before the last one used is refused.
  - The key is encrypted with ENCRYPTION_KEY. The recovery codes are kept only as SHA-256, and none of them is read unless the code is checked. No reply ever carries them, except the set-up (the key, once) and the recovery codes (once, when made).
  - Set-up has two steps: a new key as a QR code and as text, then a code from it. Nothing changes until that code is entered, and a key not confirmed within 30 minutes has to be made again. Ten recovery codes are shown once, to copy or download. New ones need a code from the app, and the old ones stop working.
  - Signing in: a right password gives a one-time challenge (10 minutes), not a session. The code or a recovery code against it gives the session, and the challenge is used once. A wrong code counts towards the same lock as a wrong password (5 in a row, 15 minutes), and the lock ends the challenge. Login activity shows "password right, code asked", "wrong code", and whether a sign-in used a code or a recovery code.
  - The company setting (Settings › Sign-in security) is the Super Admin's: no one (the default), Super Admins, all staff, or everyone including partner portal logins. To require it of themselves, the Super Admin must have it on already. Someone it covers who has not set it up signs in with the password, and can then reach only the set-up and their own account: the API refuses everything else with TWO_FACTOR_SETUP, the realtime connection is refused, and the app shows only the set-up page.
  - Turning it off needs the password and a code, and is refused while the company requires it. Only the Super Admin resets someone else's (a lost phone), for staff on Team and for portal logins on the partner's page. The reset signs them out everywhere. Every change is in the audit log.
  - A password reset by email leaves two-factor as it is, so the email alone does not get past it.

**I3: partner staff** (20.1, 20.2) **(built).** Code: `backend/src/modules/partners/staff.js` (the areas, the built-in roles, the route table and its guard, the trimmed overviews, the team), `model.js` (PartnerRole), `middleware/auth.js` (the role in each request), `routes/index.js` (the guard before every portal route); screens: Team in the portal (`frontend/src/features/portal/Team.tsx`), the menu and pages by role (`PortalApp.tsx`), the overviews; tests: `backend/tests/partner-staff.test.js` (10).
- **A partner's business administrator adds its own employees** in the portal (Team): their name, email and role, an invitation, switching a login off, and sending a new invitation.
- **Roles inside the partner:**
  - built in, and editable: Business administrator, Sales employee, Accountant, Warehouse employee and Service technician;
  - roles of its own as well;
  - permissions by area (buying, selling, stock, money, warranty, rewards, reports): view, and manage (create, update, cancel);
  - approve for money, export for reports, and manage users.
- **Every portal route needs its area's permission.** Logins made before this, and those staff make, are business administrators.
- **A vendor's portal** works the same way, with its own areas.
- **Decisions made while building it:**
  - The areas of a distributor's and a dealer's portal: Buying, Selling, Stock, Money (see, create and change, approve), Warranty, Rewards, Reports (see, print and export) and Team (manage). A vendor's: Orders, Money (see, approve), Claims, Reports and Team. "Create and change" covers creating, updating and cancelling.
  - Every portal route is in one table (`RULES`), which names the permissions any one of which is enough, and the guard checks it before the route runs. A route not in the table is refused, and a test walks every registered portal route to check it has a rule. Some rules take one of several: a shipment can be opened from buying, selling or stock, and receiving it is for buying or stock. A file upload needs a permission to change something somewhere. A report as a CSV or Excel file needs "print and export".
  - A login with no role is a business administrator: every login the company makes, every dealer login a distributor makes for its new dealer, and every login made before roles. The built-in roles are made for a partner the first time its Team is opened. The administrator's role is fixed. The others start with sensible permissions and can be changed, but not renamed or removed. A partner's own roles can be removed once no one has them.
  - The overview is open to every role and shows only what the role can see. A figure it cannot see comes back empty, not as zero, and the page leaves out its tile and its panel. The menu and the pages follow the role too: a page the role does not include says so and points to the business administrator, and buttons the role cannot use are not shown. The API refuses them anyway and names the permission needed.
  - A role change counts from the person's next request. Switching a login off also signs it out everywhere. Nobody changes their own role or switches themselves off. A partner always keeps one active business administrator. Every change is in the audit log.
  - Someone who may manage users without being a business administrator cannot raise anyone above themselves. They cannot:
    - give the administrator role, or a role allowing more than their own;
    - change an administrator, or someone whose role allows more than theirs;
    - change their own role, or make a role allowing what theirs does not.
  - The Super Admin still sees every portal login on the partner's page, and can reset its two-factor (I2).

**I4: end-customer pages** (17, 12.3, 12.4) **(built).** Code: `backend/src/modules/mypages/` (auth.js: the codes and the session; service.js: the pages; requests.js: the shop and the service team; pdf.js: the bill), `partners/warranty.js` (the claim's steps as an event), `partners/staff.js` and `scopes.js` (the dealer's share); screens: the customer's pages at `/my/<company>` (`frontend/src/features/mypages/CustomerApp.tsx`), Customer requests for staff, with the switch that opens the pages, and Warranty › Customer requests in the dealer's portal; tests: `backend/tests/customer-pages.test.js` (9).
- **A light, phone-friendly customer portal.** The customer signs in with a one-time code sent by SMS or email, through a configured channel only. When none is set up, the page says sign-in is not available. There is no password.
- **The pages:**
  - My products: units sold to this phone or email, with their warranty;
  - Product registration: a serial number with the bill number, which links an eligible unit to the customer;
  - Warranty verification: a public serial look-up with the status and eligibility, and no prices or supply chain;
  - My invoices: dealers' retail bills to them, as PDFs;
  - Service request: repair or replacement, the fault, photos, contact details and the preferred service method. It goes to the dealer that sold the unit, or to the company's service team, and the dealer raises the warranty claim from it;
  - Track service;
  - Notifications;
  - Profile: name, email, address and consent.
- **Never shown to a customer:** partners' purchase prices, credit limits, or who supplied whom.
- **Decisions made while building it:**
  - The pages are at `/my/<company's short name>`. They are closed until the Super Admin opens them (Customer requests › Your customers' pages), where the link to give customers is shown, with whether SMS and email codes can go.
  - **Signing in:**
    - A code goes by the company's SMS gateway (Customer CRM settings), with the DLT template set there. An email code goes by the company's mail relay, else by the platform's mail. With neither set up, the page says signing in is not available. A code that the provider did not take is not kept, and the customer is told it was not sent.
    - Codes are 6 digits, kept only as a keyed hash. Each works once, for 10 minutes and 5 tries. A phone or email gets one a minute and 5 an hour, and each network address is limited too (10 code requests in 15 minutes).
    - The session is a 30-day token signed with its own key, so it is never taken as a staff or partner session, nor they as it. "Sign out on every device" ends every token.
  - **Whose records:**
    - A customer is the phone or the email they proved with a code. Only that finds their records: dealers' retail bills with the same phone (with the same country code, however it was typed) or the same email.
    - A phone and an email are two sign-ins, unless the bills carry both. The other contact detail on the profile is for the service team only, and finds nothing.
  - **Product registration:**
    - The serial number and the number of the bill it was sold on make a unit the customer's: a gift, a second owner, or a bill with another phone on it. A unit someone has registered is theirs, and nobody else can register it.
    - Registering shows the unit, never the bill, which stays its buyer's. Five wrong pairs a day are allowed.
    - A replacement under warranty keeps the registration.
  - **The warranty, as a customer is told it:** under warranty until a date, with the days left; scheduled from one date to another (the 4-month rule); not started; ended; or none. Grace periods and the dealer's dates are never shown.
  - **The public warranty check** gives the product and the warranty only: nothing about the shop, the buyer or the price. Units still with the company or a vendor are not found.
  - **My invoices:** the dealers' bills to them, as a PDF with the shop's details, the lines with serial numbers, the GST and what was paid.
  - **Service requests:**
    - Repair or replacement, what is wrong, how (a visit, carried in, or collected), contact details, and up to 5 photos or PDFs. Uploads are held to the customer. One open request per unit.
    - A request goes to the shop that sold the unit, or to the service team if the customer chooses, or if there is no shop.
    - The shop sees it in its portal (Warranty › Customer requests: see needs warranty.view, act needs warranty.manage). It raises its warranty claim from it, with the customer's words, name and phone, or closes it itself as done or turned down, with the reason.
    - The service team sees its own requests in Customer requests (services.view), opens a service ticket from one (services.create), with the customer found by phone or added, or closes it (services.edit). The shops' requests can be followed there too.
  - **Track service and notifications:**
    - The claim's steps (passed on, accepted, done, turned down) and the ticket's (assigned, started, waiting, done, closed) reach the customer as notices. A closed claim or a finished ticket closes the request.
    - These steps are business events, so a step missed is tried again. The customer sees the claim's or the ticket's state as it is now.
    - Notices are on the pages. Messages about them by SMS or email are the outreach campaigns' work.
  - **The profile:** name, the other contact detail, the address, and yes or no to offers and invitations. That choice is written on the company's customer list for every channel, from their page, in the consent log. Service messages about their own products are always allowed.

**I5: conversations and notifications** (19) **(built).** Code: `backend/src/modules/conversations/` (model.js, service.js: who may write to whom, unread counts, files, shipment reports; index.js: the staff, portal and customer routes), `partners/dues.js` (the payment-due job), `partners/retail.js`, `trade.js` and `network.js` (the added notices), `partners/staff.js` (the Messages area and its rules) and `scopes.js` (the partner's share); screens: Messages for staff (`frontend/src/features/messages/`, one inbox shared by all three), Messages in the portal (`frontend/src/features/portal/Messages.tsx`), with Message and Report a problem on a shipment's page, and Messages on the customer's pages; tests: `backend/tests/conversations.test.js` (7) and `backend/tests/network-notices.test.js` (4).
- **Conversations, about a transaction or general, between the allowed parties only:**
  - vendor and company;
  - distributor and company;
  - dealer and its distributor;
  - dealer and company;
  - customer and the dealer that sold to it, or the company's service team.
- **Never allowed:** conversations from distributor to distributor, or with parties not linked. Each side lists only whom it may write to.
- **Where they are read:**
  - staff, in an inbox. Which company staff see which: purchases.view for vendors, billing.view for distributors and dealers, warranty.view or services.view for customers;
  - partners, in Messages in the portal;
  - customers, in Messages on their pages.
- **Messages** can carry files, and show unread counts.
- **The 14 notification events of 19.1:** each is checked, and the missing ones are added. For example:
  - a dealer's sales invoice, to the Super Admin;
  - a warranty started, to the holder;
  - a payment due, to the buyer;
  - reward points earned, to the partner.
- **Decisions made in building it:**
  - **One conversation per pair and subject.** A conversation is general (by subject) or about one record: a shipment, a warranty claim or a service request, which both sides must be on. Starting one that exists adds to it, whichever side starts.
  - **Who may write to whom, checked at every message:**
    - The server lists only the parties a reader may write to, and refuses any other, whoever asks.
    - A dealer writes to the customers who sent it a service request; a customer writes to the shops on their bills.
    - A link ended, or a partner switched off, closes the conversation: it stays to read, and no one can write in it.
    - Vendors write only to the company.
  - **Who reads:**
    - The company's staff never see a conversation between a dealer and its distributor, or between a customer and a shop.
    - Messages are only ever added, never edited.
    - In the portal, messages.view reads and messages.manage writes. Both are in every built-in role and can be taken away.
  - **Unread counts and notices:**
    - Unread counts are kept per reader: each side's messages count only for the other sides.
    - A new message goes first to the staff who wrote in that conversation, else to everyone whose role reads it.
    - Partners are told through their portal logins, and customers through a notice on their pages.
  - **Files:** each message carries up to 5 photos or PDFs, which must be the writer's own uploads.
  - **The 14 events:** each was checked against the code. Eight were sent already. These were added:
    - **Shortage or damage reported:** the buyer of a shipment reports it from the shipment's page, with the serial numbers and photos, in the conversation about that shipment. So it goes to the account that actually supplied it, the company or the distributor, and it is audited. It is put right with what exists: a return, a credit note, the goods sent again. Stock is not changed by the report.
    - **Payment due:** a job runs every 6 hours. It tells the buyer's portal logins 7, 3 and 1 day before a bill falls due, on the due date, and then once a week while it is unpaid, each step once per bill (calendar days in India time; a bill with nothing left to pay is never reminded). Each notice names the bill, who it is from, the date and the days left. This covers the company's invoices to partners and a distributor's bills to its dealers. When the Super Admin switches on the "Partner bill due" rule and it can run, the rule tells the buyer instead (same steps, the first one set on the rule, 7 by default), so no one is told twice; if the rule cannot run (Mango paused, its agent off, its owner no longer allowed), this job goes on. The customers' own invoices are covered by the staff rule "Invoice due soon". Nothing is sent by email, SMS or WhatsApp: only the portal notice and the web push that goes with it.
    - **Dealer registered:** when the Super Admin assigns a dealer to a distributor, both are told (registering or inviting a dealer already told them).
    - **Dealer sales invoice:** each retail bill tells the Super Admin.
    - **Warranty activated:**
      - At a retail sale, the customer is told on their pages, if they have signed in there.
      - At a receipt where the dealer_purchase months have already passed, the dealer is told, as the 6-hourly job tells it.
  - **A shortage at receipt now changes stock** (phase J3). The buyer marks what did not arrive when it receives the shipment. That stays out of its stock, and the seller credits it or says it was delivered. Report a problem stays for damage and for what is found after the receipt, and still changes no stock.

### Phase J: one page per purchase order, one replacement register, and shortages at a partner's receipt (brief sections 4, 9, 11 and 19.1)

**What exists and stays as it is:**
- Purchase requests, vendor quotations, purchase orders, the vendor's dispatch, goods receipts with inspection, shortage and damage claims to vendors with their replacement receipts, debit notes, purchase bills and vendor payments (VENDOR_SCM_PLAN phases 1–5, phase E).
- Distributors' and dealers' warranty claims, closed by a repair or a replacement.
- Returns between partners (`ReturnNote`), decided by the seller: a credit note against the company's invoice, or a credit on a distributor's sale.
- Report a problem on a shipment's page (I5), which records a shortage or damage in the conversation about it.

Phase J closes three gaps the earlier phases left. Its tests are in `backend/tests/phase-j.test.js` (32: 14 for J1, 2 for J2 and 16 for J3).

**J1: one lifecycle page per purchase order** (4) **(built).** Code: `backend/src/modules/procure/journey.js` (orderJourney) and the route `GET /procure/orders/:id/journey` (`purchases.view`) in `procure/index.js`. In `procure/payments.js`: progressOf (how far the goods have come, line by line), notComingOf and stillToCome (goods closed as not coming), orderReads (the branches an order's records are read in) and orderMoney (what is owed, and its `unbilled`). Also billedOf, onOrder and payOrder in `procure/service.js`, billNoTaken in `procure/dispatch.js`, and committed credit in `procure/credit.js` and `finance/credit.js`. Screens: Order journey in a purchase order's window (Billing › Buying; `frontend/src/features/billing/tabs/OrderJourney.tsx`, shown in `BuyingTab.tsx` OrderSheet). Tests: 14 in `phase-j.test.js`, 4 of them across branches.
- **The order's whole life on one page,** in the order it happened, each step linked to where it was recorded:
  - the purchase requests it came from, and their approval;
  - the quotation asked, the other vendors asked for the same request (in any round) or at the same time and what each answered, the vendor's quote and its acceptance;
  - the order sent (its lines, the total with GST and the terms: "full payment in advance", "full payment on delivery" or "on credit, N days"), and the vendor's approval (who approved it) or refusal (with its reason);
  - each dispatch: carrier, tracking number, items, dates and the vendor's invoice;
  - each goods receipt (a replacement for a claim is named as one), with the serials the vendor listed that did not come and those not on its list, and each inspection step;
  - each shortage and damage claim with its history, and the debit notes approved;
  - the bills, and every payment: on a bill, as an advance on the order, or settled by a note.
- **The stages:** Requested and Quoted (when the order came from them), Ordered, Approved by the vendor (the stage key is still `accepted`; the vendor's own screen says "Approve order"), Dispatched, Received, Billed and Paid. Each is done, in progress, waiting or stopped, with its date and a note.
- **The money:** ordered, billed, paid, and to pay or paid ahead, with the due date and its state (paid, payment due, overdue, not due yet), as Buying works it out. Open claims with the vendor are counted and link to Claims.
- **Decisions made while building it:**
  - Nothing is stored: the page is read from the records each time, and it is read only. Each step names who did it, where the record keeps it.
  - "Also asked" names other vendors only. It never names the order's own vendor (asked in an earlier round), nor a quote that became another order.
  - Quantities are compared as they are kept, an order's to 2 places and a claim's to 3, so parts received and billed add up: 0.1 and 0.7 received are the 0.8 ordered.
  - Received is done when everything expected is in, and says "9 of 14" while part is. A shortage claim closed as not coming lowers what is expected ("9 of 10, 1 not coming"), so Received is done once the rest has come. Only what is still missing counts as not coming: goods that came after the claim was closed are not counted twice.
  - Billed counts the order lines of its bills that are not cancelled, as Buying does. It is in progress while anything received is not billed yet, and done when everything expected is in and billed. More than one stage can be in progress at once: an order partly received and partly billed has both Received and Billed in progress, and Paid too once something is paid on it.
  - **What is owed is the same for every reader.** Once nothing more is to come and all of it is billed, what is owed is the bills, not the whole order. orderMoney works this out for the order sheet and the order list, the journey, payments against the order, the vendor's portal and the vendor's credit. Committed credit is its `unbilled`: what the order will still owe once billed, which is nothing once its bills are what it owes. Goods closed as not coming are not counted as on order when reorder quantities are worked out (onOrder).
  - Money paid ahead on an order that will be billed no further (cancelled, or all in and billed) is not "paid": the Paid stage says "₹X paid ahead, to recover from the vendor", and the money says "To recover". A cancelled order stops every stage it had not reached.
  - **Branches.** The order is read by its id, which crosses branches. So its receipts, claims, bills and payments are read whichever branch the Super Admin is viewing: they are filed under the order's branch, or under the receiver's when the order has none. Someone held to a branch is shown only their own branch's records and the shared ones.
    - What decides what may be done is read in every branch: what is left to bill (when billing and receiving), what is still owed and the open bills (when paying), and the advance (when a bill takes it). So a payment for a billed order always reaches its bill and is never held as an advance.
    - Nothing is billed or paid twice for records the reader does not see. Billing again is refused (409), and paying a bill filed under another branch than the payer's is refused (403, "You can only work in your own branch").
    - A vendor's bill number is recorded once, whichever branch filed it.
  - Access: `purchases.view`. Another company's order, or a missing one, is not found; a malformed id is refused (422); vendor logins are refused.
  - Each state has its own icon and word, so it never rests on colour alone. The latest 4 steps show first, and the earlier ones on asking. A step's title links only where Buying opens what it names: a request (marked and scrolled into view), a quote group, a receipt or a claim (their windows), a bill (its page). Buying now follows every link it is sent, including one to the address already shown.
  - It refreshes as the order moves: its query key starts with `billing`, the entity procure's realtime event names.
- **Not done:**
  - **Done in phase K1.** An order's own status stays "partly received" when a shortage is closed as not coming: the status says what came. What is owed follows the rule above. Since K1, the order is received once nothing else is to come, and billed once that is billed.
  - **Done in phase K1.** Someone held to a branch sees nothing billed on the journey and the order sheet when another branch filed the bill, because what they are shown stays narrowed to their branch. Billing again (409) and paying it (403) are still refused, so nothing is done twice, but the screens can look inconsistent to them. Since K1, what is billed counts every branch's bills, and a bill filed under another branch shows as "Billed in another branch", without its number.
  - **Done in phase L2.** Committed credit for an order with goods closed as not coming still counts those goods (the order's total less its bills) until the rest is in and billed. Then it counts nothing. Since L2, the goods closed as not coming are left out of what is owed and of committed credit at once, whether the rest is still to come, has come, or is billed (`orderMoney`).
  - A link to a request older than the latest 100 opens the requests with nothing marked.

**J2: one replacement register** (11) **(built).** Code: the report `replacements` in `backend/src/modules/netreports/reports.js` (Problems); screens: Reports centre › Replacements, drawn from the report's own columns, with no new screen code; tests: 2 in `phase-j.test.js`, and `netreports.test.js` counted 21 reports (27 since F6).
- **Every unit given in place of another, in one list:**
  - **From the network** (`warranty.view`): distributors' and dealers' warranty claims closed by a replacement in the period. The claim, the serial replaced and the one given for it, who asked, the customer, and the warranty the new unit carries: to a date, fresh or the rest of the old one, or not started yet.
  - **From vendors** (`purchases.view`): replacements received in the period against shortage and damage claims. The claim and its receipt, the product and units, what was short or damaged (its serials, else "Goods short" or "Damaged goods"), what came instead (its serials, else how many without), and the vendor. Each row links to the claim.
- **Cards:** units replaced, those on warranty claims and those from vendors, all counted in units.
- **Decisions made while building it:**
  - Either permission opens the report; each part shows only with its own, and the note says what is left out. With neither, it is not listed and is refused.
  - "Replaced by" is the company for a warranty claim: only its warranty desk closes a claim by a replacement. "Asked by" is the partner that raised it, or "Dealer X, via Distributor D" when it came through the distributor that supplied it.
  - Filters: the period, a partner, a product (or brand or category), and a serial number, which matches the old unit or the new one. A partner holds the claims to those it raised or supplied. Vendors' replacements are the company's own purchases, so they are left out when a partner is chosen, and the note says so.
  - It is the twenty-first report, printed and exported like the others.

**J3: a shortage at a partner's receipt changes stock** (9, 11, 19.1) **(built).** Code: `backend/src/modules/partners/trade.js` (receiveTransfer, and assertCompanyUnits, which keeps a unit on a shortage still to be decided from being sent), `orders.js` (returnLines, takenBy, foundFor, decideShortage, creditAgainstInvoice), `common.js` (takeIn), `model.js` (`ReturnNote.kind`, return or shortage; `ReturnNote.foundSerials`; the sale line on each note line; the serial events `missing`, `written_off`, `found` and `lost`), `validators.js`, `services/billing.service.js` (a credit note's round-off worked out by the server), `stores/audits.js` (decideAudit: units found and lost). Where shortages are counted: the statements in `partners/trade.js` and `portal.js`, `partners/downstream.js` (`CREDITED` and `creditedLines`, shared with the reports through `netreports/kit.js`), `partners/warranty.js` (a unit's status for partners), `rewards/engine.js` (onReturn), `finance/actions.js`, `netreports/reports.js` and `portal.js`. Screens: Receive on a shipment's page in the portal (`frontend/src/features/portal/trade/Detail.tsx`, ReceiveDialog), the returns lists in the portal (`Buying.tsx`, with ShortageDecide) and Partners › Returns for staff (`PartnersTab.tsx`), a unit's status (`PartnersTab.tsx`, `portal/trade/Warranty.tsx`), Downstream sales (`Downstream.tsx`). Tests: 16 in `phase-j.test.js`, 1 of them across branches.
- **Receiving with a shortage.** A distributor or dealer receiving a shipment (from the company, or a dealer from its distributor) switches on "Something is missing" and marks what did not arrive: the serial numbers, or how many of goods without them, with a reason if it wants. The body is `{ serials?, short?: [{ productId, qty, serials? }], shortReason? }`.
  - In one transaction: the shipment is received; each product's stock takes only what arrived; the missing units are `missing`, still headed to the buyer, each with a `missing` event; the rest come into the buyer's stock as at any receipt; and a shortage note is made (series SH, waiting for the seller), for the goods at the sale's price, coupon discount and GST, with the reason or "Did not arrive".
  - Then the seller is told: a distributor in its portal, the company through its staff with `billing.edit`. It is audited (`partner.shortage`), and the "received" notice says how many were short and gives the note's number.
  - Refused, with nothing changed: everything marked missing (nothing arrived: leave it on the way and report it); a serial both scanned and marked missing; a serial not on the sale, or more units than it has; a serial not on its way to this buyer on this sale (409).
  - A scan that leaves serial numbers out offers to report them as missing. The dialog shows what the shortage is worth "about", at the bill's prices; the server works it out exactly.
- **The seller decides,** on the same list as returns: the company with `billing.edit` and `billing.create`, a distributor for its own sales with `selling.manage`. One transaction, once: a second decision is refused (409).
  - **Credit the shortage.** The company issues a credit note against the sale's invoice, at its prices, coupon discount and GST, to the paisa (or what is left on the invoice, when only rounding is in the way), moving no stock. A distributor's sale has its credited amount raised by the note's. The units still missing stay missing, no longer headed to the buyer, each with a `written_off` event. A unit found since it was reported (below) stays where it is and is not written off. The reward points earned on them come back ("Did not arrive").
  - **It was delivered** (the reason is required, and the buyer sees it). The units go into the buyer's stock as received on the day the shipment was, its stock goes up by the quantity, and the bill stands.
    - Units found in the company's stock since the shortage was reported were not delivered. In the same transaction they are credited as an accepted shortage's are: a credit note to the paisa against the invoice ("Not delivered (found in our stock)"), or a credit on the distributor's sale, and their reward points come back. Only the rest goes into the buyer's stock.
    - The note is still said delivered (`declined`), and keeps the units found (`foundSerials`) and their credit note.
    - A note whose units were all found is refused: "Credit the shortage instead".
  - Either way the buyer is told, with the units found and what is credited for them. It is audited (`partner.shortage_credit` or `partner.shortage_decline`, and `billing.create` for a credit note).
- **Found since it was reported:**
  - When a stock audit of a company warehouse is approved, a unit marked missing that it counted (one a partner reported short, or one an earlier audit missed) is back in stock there, headed to no one, with a `found` event. A unit it expected and did not count is marked missing, with a `lost` event. Both are the company's own steps: no partner is on either side, so no partner reads them (partners/scopes.js).
  - A unit on a shortage counts as found when it is the company's again and no longer on its way to the buyer on that sale, wherever it is now: on the shelf, on a move between the company's warehouses, or missed by a later count. Either way the buyer never got it on that sale.
  - Staff see the units found on a note still to be decided; once it is decided, both sides see them. The confirmations to credit the note or to say it was delivered say what happens to them.
  - While the note waits, the company cannot sell or dispatch a unit on it. It is refused (409) with "On shortage SH/…, still to be decided:", the serial numbers, and "Decide it first". So the points the unit earned on its last sale come back before a new sale earns any.
- **Where it shows:**
  - The returns lists (`?kind=return|shortage`) and a shipment's Returns panel: a Shortage badge, "short on" the sale, the units found, and its state for each side. The buyer sees Waiting for the seller (kept out of your stock), Credited, or Seller says delivered (now in your stock, with the seller's reason). The seller sees To decide, Credited or Said delivered.
  - Statements: a "Shortage" row between partners ("Did not arrive on" the sale). In the portal, the company's credit note is named as the shortage or return it is for, including one for the units found on a shortage said delivered.
  - Staff reports:
    - Company sales and distributor-to-dealer sales show the units short and the shortages credited (columns, a card and a note, only when there are any), and net value is the sales less returns and shortages. Of a shortage said delivered, only its units found count, as credited.
    - Serial number movement shows missing and written off, and a stock audit's steps as "Found in a stock audit" and "Not found in a stock audit".
    - Missing products lists partners' shortages to those who may also see billing (`billing.view`), one row per note line. Waiting is still missing, credited is written off, and delivered is found ("Found, delivered or replaced"). Units found in the company's stock are found, not written off: "Credited, found in the company's stock", "Credited: 1 found in the company's stock, 1 written off", or "Said delivered: in stock; 1 found in the company's stock, credited".
  - Portal reports:
    - Returns and shortages, with a Kind column. A note said delivered with units found reads "Said delivered; 1 found in X's stock, credited", X being the seller.
    - Purchases and sales show shortages apart.
    - Product movement has "Did not arrive, credited", taken off the change and the units in. It counts the units found and credited on a note said delivered, so the movement matches what the buyer holds.
  - Downstream sales show credited shortages apart from returns, the units found and credited included. The action centre lists them under "Returns and shortages from partners".
  - A unit's status:
    - To the buyer and the seller it reads "Did not arrive" while the unit is missing on its way to them, and while it is on one of their shortages still to be decided, even once a stock audit has found it. Once credited it stays so to the buyer until a stock audit counts it or misses it; then it is the company's own matter, and the buyer sees "Passed on".
    - For a missing unit, staff see what its latest missing, written off, found or lost step says: a shortage waiting for the seller, or credited and written off, else "Missing from a warehouse".
- **Decisions made while building it:**
  - A credited shortage counts with returns in the sales reports and the statement, because its credit takes the sale back. So do the units found and credited on one said delivered. One waiting, or the units said delivered, never lower a sale.
  - Crediting moves no stock: the seller's left at dispatch, and none reached the buyer.
  - A shortage said delivered frees its quantity for a later ordinary return, except its units found and credited: only waiting and credited notes, and those units, count against what can come back. A unit found is refused on a return ("already on a shortage note"); one delivered can be returned.
  - Each note line keeps the sale line it came off, so its price and its reward points are that line's. With a product on two lines, units with serial numbers are priced on their own line, and the others come off the first line first. A serial already on a note is refused, saying whether a return or a shortage has it.
  - A unit said delivered counts its grace period from the shipment's receipt, not from the decision. If that period has already ended, its warranty starts on the day it ended, and the buyer is told.
  - Saying it was delivered needs each serial to be still missing on its way to this buyer on this sale, or found; otherwise it is refused (409, "No longer missing"). Crediting is always possible.
  - **One invoice's credit notes are rounded together** (creditAgainstInvoice):
    - The sale's credit notes together credit what their goods are worth, rounded to the rupee, as the invoice was. Each return's credit note credits the goods credited so far, rounded, less what the earlier notes credited. Four units at ₹500.60 returned one at a time are credited ₹501, ₹500, ₹501 and ₹500: ₹2,002, the invoice, not 4 × ₹501.
    - A shortage is credited to the paisa, so its credit note equals the note.
    - The sale's last units (nothing of it left to return or credit) take what is left on the invoice when only rounding is in the way (under ₹2), so the invoice is credited in full. A credit over what is left by under ₹2 also takes what is left. Over by more (a credit note made by hand took it, say), it is refused as it always was ("₹X can still be credited"), and nothing moves.
    - The difference is the credit note's own round-off, under ₹2, shown as such. A note that credits ₹1 or more below its goods' worth, by rounding alone (its own, or what the earlier notes credited above their goods' worth, given back), takes it as a discount on its total. Anything else is not rounding: the note is valued as it is.
    - Only the server works out that round-off (`roundBy` in `services/billing.service.js`). It is not an input of the API: createDoc drops it, and the route's Zod schema drops unknown keys. An edit keeps it while the note is still not rounded and its goods come to the same (only its notes edited, say); an edit that changes the goods drops it.
    - The invoice and the sale's credit notes are read in every branch, so a return decided by someone held to a branch is rounded with credit notes filed under another.
  - The statement between partners reads accepted notes only. A partner seller's units are never found (stock audits count the company's warehouses), so it misses no credit.
  - Shortage numbers run per buyer, like return numbers, so two buyers can both have SH/2026-27/0001. Reports show the buyer and the seller beside the number.
- **Not done:**
  - **Done in phase K3.** The dashboard's "Returns to decide" counts waiting shortages with the returns; both are decided on the same list. Since K3, "Returns to decide" and "Shortages to decide" are counted apart, on the dashboard and on a distributor's portal overview.
  - **Done in phase K3.** A purchases sales target (`rewards/targets.js`) takes off accepted notes only. So the units found and credited on a shortage said delivered still count towards the buyer's target. Since K3, the target takes off what the sales reports take off, those units included.
  - **The card done in phase K3.** In the portal's Returns and shortages report, the "Accepted or credited amount" card sums accepted notes only. The credit on a note said delivered with units found shows in its state, not in the card, and the row's "Amount with GST" is the note's full amount. Since K3, the card includes the credit on the units found. The row's "Amount with GST" is still the note's full amount.
  - **Done in phase K3.** Once a shortage with units found is decided, its buyer sees those units as "Passed on", as it sees a unit a stock audit has counted: there is no "credited" step for the buyer. The portal's returns list also still says "Now in your stock" under such a note, beside the units found. Since K3, such a unit reads "Did not arrive: found in the seller's stock, credited to you" while the company holds it, and the list says the other items are in the buyer's stock.
  - A unit on a shortage that is no longer the company's when the note is decided (it reached a partner another way) is neither missing nor found. So saying the note was delivered is refused (409, "No longer missing"), as before; it can still be credited.
  - **The preview done in phase K2.** When staff edit a credit note that carries the server's round-off, the editor's preview leaves the round-off out, so it can differ from what is saved by under ₹2. An edit that changes its goods drops the round-off, and the new total may then be refused as more than is left on the invoice. Since K2, the preview keeps the round-off while the goods come to the same, as the server does. An edit that changes the goods still drops it, and can still be refused.

### Phase K: the vendor's profile and page, product specifications and barcodes, and the Phase J leftovers (brief sections 3 and 6; the leftovers of 4, 9, 11, 13 and 18)

**What exists and stays as it is:**
- Vendors: name, company, contact person, phone, email, GSTIN, address, opening balance, credit days and limit, warranty months and notes, with portal logins, the credit account, quotes, orders, dispatch, bills and payments (VENDOR_SCM_PLAN phases 1–5, phase E).
- Products: the catalogue with one photo (`photoId`), a low-stock level (`lowStockAt`), a reorder quantity (`reorderQty`) and a default vendor; the product CSV; the serial register.
- Serial number boxes that take what a scanner types, a pasted list, a file or the phone's camera (`Receipts.tsx` SerialBox).
- Phase J's order journey, replacement register and shortages at a partner's receipt.

Phase K adds to them in three parts. Its tests are in `backend/tests/phase-k-vendors.test.js` (27), `phase-k-products.test.js` (21) and `phase-k-leftovers.test.js` (4): 52 in all. A second review found 18 problems, and its fixes are in the items below. Two tests in `phase-j.test.js` now expect what phase K changed: an order closed short and then billed reads billed, and someone held to a branch sees another branch's bill as "Billed in another branch", with the order's whole money. `network-dashboard.test.js` expects `shortages` among what waits. No permission was added. There are no frontend tests: the screens are type-checked (`tsc -b`), not run.

**K1: the vendor's profile and its page, and the two purchase-order leftovers of phase J1** (3, 4) **(built).** Code: `backend/src/modules/billing-plus/model.js` (the Vendor's `pan`, `brands`, `status`, `statusReason`, `bank` and `documents`; vendorStatus), `validators.js`, `parties.js` (vendorView, panMismatch, productBrands, setBank and bankChanged, setVendorStatus, revealBankAccount, listVendors), `vendor-docs.js` (new: the documents and remindExpiring), `controller.js` and `index.js` (the routes and the job `billing.vendorDocs`), `csv.js` (PAN, brands and standing), `purchases.js` (a bill cancelled or deleted), `controllers/files.controller.js` and `services/files.service.js` (a vendor's file by its id), `procure/payments.js` and `jobs/lease.js` (onceClaimed). In `backend/src/modules/procure/`: `service.js` (vendorOf and HELD; statusOf, refreshOrderStatus and refreshShortOrders; orderView and listOrders with every branch's bills; the order list's vendorId filter), `quotes.js` (quoteVendors, askQuotes), `claims.js` (closeShort), `journey.js`, `dispatch.js` (matchOf) and `index.js` (`GET /procure/quote-vendors`, the job `procure.shortOrders`). Screens: the vendor's page (`frontend/src/features/billing/vendor/VendorDetail.tsx`, `VendorDocs.tsx` and `types.ts`, new), `VendorForm.tsx`, `tabs/VendorsTab.tsx`, Ask for quotes in `tabs/QuotesView.tsx`, the order dialogs in `tabs/BuyingTab.tsx`, the vendor picker in `PurchaseEditor.tsx`. Tests: 27 in `phase-k-vendors.test.js`, 8 of them for the J1 leftovers.
- **On the vendor:**
  - its PAN;
  - its bank account: the holder, the account number, IFSC, bank, branch and a UPI ID;
  - the brands it supplies;
  - its standing: active, on hold or blocked, with the reason;
  - its documents: GST certificate, PAN card, cancelled cheque, agreement, MSME / Udyam certificate or another, each with its number, expiry date, a note and the file (a PDF or an image).
- **The vendor's page,** opened from its row in Billing › Vendors or by a link (`?vendor=<id>&view=<tab>`):
  - Overview: the standing and its reason, with who set it and when; to pay, purchased, paid and credit; the profile and the brands; the bank account, masked; the vendor's credit, its stock and portal access; Purchase, Pay, Ledger, Edit, and "Put on hold or block".
  - Orders, Bills, Payments, Claims and Quotes, for those with purchases.view.
  - Documents and Statement.
- **Billing › Vendors** is split into In use, On hold, Blocked and All. A row marks a vendor on hold or blocked, and its documents expired or expiring.
- **Asking for quotes** lists first the vendors that carry the brands asked for, each marked "Carries X".
- **The two J1 leftovers:** an order whose goods still to come were all closed as not coming is received, then billed; and someone held to a branch sees what another branch billed.
- **Decisions made while building it:**
  - **PAN:** five letters, four digits and a letter, upper-cased. With a GSTIN it must be characters 3 to 12 of it, or it is refused (422), naming the GSTIN's PAN part. It is checked on adding and on editing, and in the vendor import's preview and commit. On an edit a field sent cleared counts as cleared, so clearing the GSTIN and changing the PAN in one save checks the new PAN alone. On an import's update row, a blank column uses the saved value.
  - **The bank account:**
    - The account number is 9 to 18 digits (spaces and hyphens are dropped). The IFSC is four letters, a 0 and six letters or digits, upper-cased. A UPI ID is name@bank.
    - The number is encrypted with `utils/crypto.js` and is not read unless asked for. No response, list, export, audit or notice carries it: it shows as XXXX1234.
    - Left out of an edit, the saved number stays. null removes the bank details.
    - Staff with vendors.edit can see it whole (`GET /billing/vendors/:id/bank-account`, not cached). Each look is audited (`vendor.bank.view`) without the number, and the page hides it again after 60 seconds.
    - A change is audited (`vendor.bank`) with what changed, the number masked. It is told to the Super Admins and to staff with purchases.edit, never to the one who made it: "Bank details of X changed by Y", asking them to check the new account with the vendor before paying into it. Bank details given with a new vendor are audited only. A save that changes nothing is not audited.
  - **Brands:** up to 30. Each is matched without case to the brands the company's products carry and spelt as they are; a brand no product has is kept as typed. The form offers the products' brands (`GET /billing/vendors/brands`). The vendor list's search also finds PAN and brands.
  - **The standing:**
    - It has its own route (`POST /billing/vendors/:id/status`, vendors.edit); adding and editing a vendor no longer take `active`. On hold and blocked need a reason. The reason, who and when are kept, and every change is audited (`vendor.status`, "X: Active → On hold (reason)"). The old `active` flag stays in step (blocked is inactive), and a vendor made before reads its standing from it.
    - On hold or blocked, these are refused (409, with the reason): a new request for quotation, a new purchase order, and a purchase request sent straight to the vendor. A purchase request naming a blocked vendor is refused too; one naming a vendor on hold without asking it is allowed.
    - What is open still finishes: goods are received, bills are recorded and paid, notes are made.
    - Blocked vendors are left out of the vendor pickers unless the picker has the vendor already (`include`). So the purchase editor keeps the vendor an edited bill is from. The list's `status=active` means in use: active and on hold. The order dialogs disable a vendor on hold and give its reason.
  - **Documents:**
    - Up to 50 per vendor. The file is uploaded for the vendor's documents and must be a PDF or an image (else 422). Staff with vendors.edit add, change, replace and remove them, each audited (`vendor.document.add`, `.update`, `.remove`); vendors.view reads them.
    - Each is valid, expiring (within 30 days), expired or without expiry, with the days left. The vendor carries the counts, which Billing › Vendors shows.
    - A file replaced or removed is deleted, so its link stops working (404). A vendor's file is not opened by its id except by whoever uploaded it, and that holds only until the file is on a vendor: once it is, `GET /files/:id` and `DELETE /files/:id` are refused (403). It opens from the vendor's documents, where who may see it is checked.
    - **A cancelled cheque** shows the account number, so it is guarded in the same way. Its file is never in the list, and its number shows only to vendors.edit. The file opens only through `GET /billing/vendors/:id/documents/:docId/file`, for vendors.edit (403 otherwise). The JSON reply is not cached, the signed link works for 5 minutes, and every vendor document file is served `Cache-Control: private, no-store`. Each look is audited (`vendor.document.view`). Its number is left out of audits and notices. (Since phase L1 a cheque cannot be given another kind, and what is guarded is a stored mark on the document, not its kind alone: see L1.)
    - **Expiry notices:** a job (`billing.vendorDocs`, every 3 hours, once per company per day) tells the staff with vendors.edit of a document within 30 days of its expiry and of one expired. Each document is told once for each stage, with a link to the vendor's documents.
      - Each notice is claimed on the document, so two servers never send it twice.
      - A notice nobody received (no one active edits vendors) is given back and tried on a later day. The day counts as done only once a run has gone through every document.
      - A new expiry date or file starts the notices again. Blocked vendors' documents are not followed.
  - **The page's tabs** read the existing lists by vendor: purchase orders (`GET /procure/orders?vendorId=`, added), bills, vendor payments, claims, quotes and the ledger. A tab named in a link that does not exist, or that the reader may not see, opens the overview.
  - **CSV:** the vendor import reads PAN. The export adds PAN, Brands and Status. Bank details are never exported.
  - **Vendors to ask for quotes** (`GET /procure/quote-vendors`, purchases.create), for a request or for the products picked:
    - The brands are the products'. Vendors carrying them come first, those with more of them first, then the rest; each group is in name order.
    - A vendor on hold is listed with its reason and cannot be picked; asking it is refused. Blocked vendors are left out.
    - Up to 500 are listed. The carriers are read first, so the cut never leaves one out.
  - **An order with nothing more to come:**
    - An order's status no longer waits for goods closed as not coming. With nothing else to come it is received, and billed once all that came is billed.
    - The status is worked out again when a shortage on it is closed as not coming, when goods are received or billed, and when one of its bills is cancelled or deleted. Then billed goes back to received, and the order is owed again. After a shortage is closed, a bill is recorded (through `refreshOrderStatus`) or a bill is gone, the status is written only if no one changed it since it was read; else it is read again, up to 3 times. (Since phase L2 the order carries a revision counter that closes the race this left, and it is read again up to 15 times: see L2.)
    - The order sheet, the order list, the journey and the vendor's portal all show it.
    - A job (`procure.shortOrders`, every 6 hours) puts right the orders closed short before this and left partly received with nothing more to come: all of them, 200 at a time.
  - **A bill in another branch:**
    - What is billed on an order counts its bills in every branch, as billing again does (it is refused, 409). Someone held to a branch sees a bill filed under another branch as "Billed in another branch", with no number, amount or link: on the order sheet, in the match and on the journey.
    - The order's money (billed, paid, what is owed) is its own, from its bills in every branch: on the sheet, the list, the journey and the match. Receipts and payments filed under another branch are still not shown to them.
    - `orderMoney` also returns `payable`: for staff held to a branch, the balance minus what is open on bills filed under other branches. `payOrder` refuses more than `payable` (403, "You can only work in your own branch: ..."), and `payAgainstOrder` skips other branches' bills for such a payer. The Pay button and its pre-fill use `payable`.
    - Cancelling or deleting an order's bill unlinks the vendor invoice it billed.
    - For staff held to a branch, the match reports a disagreement with another branch's bill without naming it.
- **Not done:**
  - **Done in phase L1.** A vendor has no profile page in its portal, so it cannot see its PAN, bank details or documents there. Only staff change its bank details. Since L1, a vendor reads its own profile in its portal, read only. Only staff still change its bank details.
  - **Done at the close of phase L.** The vendor portal's order list read "part" received for an order closed short; it now reads "all" when the order's status is received or billed (`received`, in `partners/service.js`; tested in `phase-l-orders.test.js`).
  - **Done at the close of phase L.** The product form's default-vendor picker now keeps the product's own vendor in the list (`include`), even when that vendor has since been put on hold or blocked.
  - **Done in phase L2.** An order received with goods closed as not coming, and not billed, still owes its whole total, and committed credit counts it in the same way (the J1 item above stands). Since L2 it owes what has arrived, and committed credit counts only that.
  - **Still open after phase L.** The two jobs have not run against the live database. Phase L adds a third job and a start-up pass of its own, which have not either.
  - **Done in phase L2.** The status written only if unchanged since it was read (two changes at the same moment) has no test of its own. Since L2 it has tests that hold a write between its read and its write.
  - **Done in phase L2.** The order-status race is only partly closed: a cancel and a bill recorded in the same few milliseconds can still conflict. A status revision counter on the order would close it. Since L2 the order carries that counter (`statusRev`).
  - **Done in phase L1.** A cheque re-labelled to another kind shows its number and file to staff who only read vendors. Since L1 a cheque cannot be re-labelled by anyone, and a paper once given the cheque kind stays guarded.
  - **Done in phase L2.** An order received and closed short with no bill still shows its whole total as owed in `orderMoney`.
  - **Still open after phase L.** The new screens were only type-checked. The screens of phase L are only type-checked too.

**K2: product specifications and barcodes, with scanning, and the credit-note preview of phase J3** (6, 11) **(built).** Code: `backend/src/utils/barcode.js` (new: checkDigit, normalBarcode, barcodeProblem, lostZero, parseSpecs, specsText), `models/crm.js` (the Product's `specs` and `barcode`, and a unique index), `validators/index.js` (`product.specs`, `product.barcode` and the look-up's query), `services/billing.service.js` (productFilter and listProducts, productByBarcode, the barcode checks in createProduct and updateProduct), `routes/index.js` and `controllers/crm.controller.js` (`GET /products/barcode`), `modules/billing-plus/csv.js` (the Barcode and Specifications columns), `modules/partners/portal.js` (catalog) and `partners/service.js` (vendorOrder: its lines' barcodes). Screens: `frontend/src/features/billing/product/scan.tsx` (new: the barcode rules, the serial boxes' guard), `product/ProductForm.tsx`, `ProductDetail.tsx` and `lib.ts`, `editor/ProductAdder.tsx`, `DocEditor.tsx`, `PurchaseEditor.tsx`, `tabs/Receipts.tsx` (SerialBox), `partners/trade.tsx` (ProductSearch and the line editor), `warehouses/TransfersTab.tsx` and `AuditsTab.tsx`, `portal/dispatch.tsx`, `portal/trade/Detail.tsx` (ReceiveDialog), and `lib/money.ts` (previewTotals). Tests: 21 in `phase-k-products.test.js`.
- **Specifications:** name and value pairs on a product ("Resolution: 4 MP"). They are edited on the product form, shown on the product's page, and carried in the product CSV.
- **A barcode:** one per product, unique in the company, checked when typed, imported and exported.
- **Scanning:** a scanner types the code and presses Enter. Where products are picked, a scanned barcode adds the product. Where serial numbers are scanned, a product's barcode is refused.
- **The J3 leftover:** the credit-note editor's preview keeps the server's round-off.
- **Decisions made while building it:**
  - **Specifications:**
    - Up to 30, in the order typed. A name is required, at most 60 characters, once per product (in any case), without ':' or ';'. A value is at most 200 characters, without ';' (a ':' is fine).
    - An edit sends the whole list. Left out, the list stays; an empty list clears it.
    - In the CSV they are one column: "Resolution: 2 MP; Lens: 3.6 mm". A part without a colon is a name with no value. A part without a colon and longer than 60 characters (a sentence about the product) goes under "Details". An exported file reads back unchanged.
  - **What a barcode can be:**
    - A number of 8, 12 or 13 digits is an EAN-8 (or, starting with 0 or 1, a UPC-E), a UPC-A or an EAN-13. A 14-digit code starting with 0 is a GTIN-14: its check digit is checked, and it is kept as its EAN-13 or UPC-A. The last digit must be the check digit, and the error names the digit expected. A UPC-E that is not also a valid EAN-8 is stored as its UPC-A. Anything else is Code 128 text: 4 to 48 printable keyboard characters.
    - It is kept, compared and looked up in one form. Spaces and hyphens are dropped only when the result is a valid GTIN; otherwise the text is kept as typed ('2024-0001' and '1234-5678' stay Code 128). An EAN-13 starting with 0 is kept as the UPC-A it carries, because a scanner may send either.
    - A number a spreadsheet turned into "8.90123E+12" is refused, with a message saying to format the column as text. '' or null clears the barcode.
  - **One product per barcode:** a unique index on the company and the barcode, among products not deleted that have one. The index is case-sensitive, but uniqueness is checked in any case ('abc-123' and 'ABC-123' clash) by `assertBarcodeFree` and the CSV. (Since phase L3 the unique index is on the barcode keys, so the database holds the case and the either-reading rule too, also when two saves race: see L3.)
    - A clash is refused (409, "The barcode X is already on <name> (SKU …)"), on the barcode field and with the other product's id. Two saves at the same moment get the same answer.
    - A deleted product's barcode can be used again, and another company may use the same one.
  - **Looking a barcode up:** `GET /products/barcode?code=` (products.view) finds the product, active or not. It matches exactly; else, for a code with letters, it takes the one product that has it in another case (a camera reads letters as capitals). None is 404 ("No product has the barcode X"). Partners cannot use it (403).
  - **Searching:** the staff product search and the portal catalogue (distributors and dealers, active products only) match the whole barcode only. They put its product first, then the rest in name order, across pages. The inventory list's search finds a product by its barcode too. Vendors cannot search the catalogue (403).
  - **The product CSV:**
    - The Barcode and Specifications columns are read with the form's checks. A barcode another product has, or one an earlier row of the file has, is an error on that row, in the preview and in the commit. An update row that gives a product a new barcode frees its old one for the rows after it.
    - "-", "n/a", "nil", "none", "#N/A", "N.A.", "NULL", "nan" or only zeros in a barcode cell means no barcode. Spreadsheet errors ("#REF!", "#VALUE!") are refused. A 6-, 7-, 10- or 11-digit number that would be a valid code with a 0 in front is refused: a spreadsheet cut the 0 off. A product's own saved barcode is not checked this way. A row refused for its PAN or barcode no longer reserves its GSTIN, name, SKU or phone for later rows.
    - The export has Barcode after SKU, and Specifications. The template shows an example of each.
  - **Adding a product by its barcode:**
    - The billing document editor adds the scanned product, or 1 more to its line. A line with serial numbers typed under it (its description) gets a new line instead. The product adder in Buying and Quotes adds it with the quantity typed.
    - The purchase editor has a "Scan a barcode" box that adds the product, or 1 more to its line.
    - The product search in the partner line editor, a warehouse transfer and a stock audit does the same. On a stock audit, a scanned product the audit refuses is taken off the screen; a product without serial numbers gets 1 more counted, kept with Save count. A product not on the audit is added at once with 1 counted. Scans made while a save is running are counted on the screen.
    - Enter in the product search box never submits the form around it: it tries the text as a barcode.
  - **Serial number boxes refuse a product's barcode** ("That is the barcode of X; scan the unit's serial number") and take it back out:
    - This applies in the receipt and inspection boxes (`Receipts.tsx` SerialBox, which Claims also uses), the partner line editor, transfers (new, receive, settle), the vendor's dispatch, a partner's Receive dialog and a stock audit's serial count.
    - A code already known as a serial on that line is not looked up; any other code is looked up once. Staff screens use `GET /products/barcode` and the portal uses its catalogue search. A vendor cannot search the company's products, so the vendor's dispatch uses the barcodes now sent with its own order's lines.
    - A look-up that fails (no products.view, or any error) keeps the code as a serial, so a scan is never blocked.
  - **The credit-note preview:** previewTotals takes the saved totals (`keep`). The document editor passes them when it edits a document that is not rounded. The preview then keeps the server's round-off (under ₹2) while the goods come to the same, as `services/billing.service.js` buildDoc does.
- **Not done:**
  - A product has one photo, not several.
  - The serial boxes look for a barcode only on Enter or a camera read. A pasted list, or one read from a file, is not checked.
  - The partner line editor's serial boxes have no list of known serials, so each new code costs one catalogue search (remembered per code).
  - The check for a cut-off leading 0 is in the CSV import only: the product form takes an 11-digit number as Code 128 text.
  - **Done in phase L3.** Two saves of case-variant barcodes at the same instant are not caught by the case-sensitive index. Since L3 the unique index is on the barcode keys, which hold the barcode in capitals.
  - **Done in phase L3.** A code valid as both EAN-8 and UPC-E is kept as EAN-8. Since L3 it is still kept as the EAN-8, but it is found by either reading and refused as a clash with the other.
  - **Done in phase L3.** A numbered label whose digits form a valid EAN-8 is stored as 8 digits without a warning. Since L3 the save answers with a warning that says so, and never refuses for it.
  - An edit of a credit note that changes its goods still drops the round-off, and the new total may still be refused as more than is left on the invoice.

**K3: the other leftovers of phase J3** (9, 11, 13, 18) **(built).** Code: `backend/src/modules/partners/dashboard.js` (what waits: returns and shortages apart), `partners/portal.js` (tradeSummary: `shortagesToMe`), `partners/staff.js` (trimTradeSummary), `rewards/targets.js` (linesOf), `netreports/portal.js` (the Returns and shortages report), `partners/warranty.js` (unitStatus and portalSerial: `credited`). Screens: the Super Admin dashboard (`frontend/src/features/dashboard/network.tsx`), Partners › Returns (`partners/PartnersTab.tsx`), a distributor's overview (`portal/trade/Overview.tsx`), the portal's returns lists (`portal/trade/Buying.tsx`, MyReturns and ReturnRows) and a unit's status (`portal/trade/Warranty.tsx`). Tests: 4 in `phase-k-leftovers.test.js`, one for each item below.
- **Returns and shortages to decide are counted apart:**
  - On the Super Admin dashboard, "Returns to decide" counts returns only (an older note with no kind is a return) and opens Partners › Returns with returns (`?kind=return`). "Shortages to decide" opens it with shortages (`?kind=shortage`).
  - Partners › Returns reads `?kind=` and has a Returns / Shortages filter. With shortages chosen, the state filter's "Accepted" reads "Credited", and the empty list names what the filter is.
  - A distributor's portal overview has "Returns to decide" and "Shortages to decide" (`returnsToMe` and `shortagesToMe`), each opening its selling returns of that kind. A login without selling.view gets neither (null), and a dealer has none to decide. The portal's returns list reads `?kind=` and has the same filter.
- **A purchases target** takes off what came off the sales as the sales reports count it (`CREDITED` and `creditedLines` from `partners/downstream.js`): accepted returns, credited shortages, and the units of a shortage said delivered that were found in the company's stock first, at the sale line's price before GST.
- **The portal's Returns and shortages report:** the "Accepted or credited amount" card sums the credit of the decided notes with the same helpers, within the product filter, the units found included. The report's note says so, only when there are some.
- **What the buyer sees:**
  - A unit's status: a new one, `credited` ("Did not arrive: found in the seller's stock, credited to you"). It is for a unit the company holds again and is sending to no one, which is among the units found on one of this buyer's decided shortages (credited, or said delivered). It used to read "Passed on".
  - Its returns list, under a shortage said delivered with units found: "Found in the company's stock, so credited: …" and "The other N items are now in your stock". "Now in your stock" is said only when none was found.
- **Decisions made while building it:**
  - A unit reads credited only while the company holds it and is sending it to no one. Once the company sends it to someone else, it reads "Passed on" again.
  - A unit credited and written off, with no stock audit since, still reads "Did not arrive". A unit written off and counted by a stock audit afterwards still reads "Passed on", as phase J decided: only the units found before the decision are on the note (`foundSerials`).
  - The report's count card "Accepted or credited" still counts the notes accepted in full; only the amount card includes the units found.
- **Not done:**
  - The report's rows still show each note's full "Amount with GST", also for a shortage said delivered with units found. Its state says how many were found and credited.
  - A unit on a shortage that is no longer the company's when the note is decided is still neither missing nor found (the J3 item above stands).

### Phase L: the vendor's own profile, the order-status race and what a short-closed order owes, and the barcode edge cases (brief sections 3, 4 and 6; the leftovers of phase K)

**What exists and stays as it is:**
- The vendor's profile, standing, bank account (masked), documents and expiry notices, kept and changed by staff (phase K1), and the vendor portal's overview, orders, bills, payments, credit and ledger (the page was first named Statement; see [VENDOR_SCM_PLAN.md](VENDOR_SCM_PLAN.md) for the vendor's own tax invoice and ledger paper).
- The order's status (open, partly received, received, billed, cancelled), worked out from its lines, bills and goods closed as not coming; `orderMoney` as the one place what is owed is worked out; the order journey (phase J1, K1).
- A product's barcode, kept in one form, with its look-up, search, CSV and scanning (phase K2).

Phase L closes the three groups of leftovers that phase K listed as not done. It has no new permission and no new setting. Its tests are in `backend/tests/phase-l-vendors.test.js` (16), `phase-l-orders.test.js` (20) and `phase-l-barcodes.test.js` (27): 63 in all, and all three files pass. Two assertions in `phase-k-vendors.test.js` now expect what phase L changed: a cheque given another kind is refused (422) instead of re-labelled, and a short-closed order whose bill is cancelled owes the 9 units that came, with the tenth as not coming, instead of the whole 10. A review of the first build of phase L found six problems, and its fixes are in the items below. `docs/postman/MangoFlo.postman_collection.json` is regenerated with the new route (1042 requests). The screens are type-checked (`tsc -b`), not run: there are no frontend tests.

**L1: the vendor's own profile in its portal, and the cancelled cheque that was re-labelled** (3) **(built).** Code: `backend/src/modules/partners/vendor-profile.js` (new: vendorProfile), `partners/index.js` (`GET /portal/vendor/profile`), `partners/staff.js` (its rule in the RULES table), `billing-plus/vendor-docs.js` (isGuarded, settleGuards, portalDocs; listDocs, openDoc, addDoc, updateDoc, removeDoc and remindExpiring), `billing-plus/model.js` (the document's `guarded` mark) and `parties.js` (maskedNo, now shared). Screens: Your profile in the vendor portal (`frontend/src/features/portal/profile.tsx`, new, with a Profile entry in the vendor menu and the route `/portal/profile` in `PortalApp.tsx`) and the staff documents dialog (`frontend/src/features/billing/vendor/VendorDocs.tsx`). Tests: 16 in `phase-l-vendors.test.js`, one changed in `phase-k-vendors.test.js`.
- **The profile page,** read only: a vendor login sees its own company's:
  - details: name, company, contact person, phone, email, address, city, state, GSTIN, PAN and brands;
  - standing: active, on hold or blocked, and a line asking it to speak to the company when it is not active;
  - credit terms: days to pay and credit limit;
  - bank details: the holder, the account number as its last four digits, IFSC, bank, branch and UPI ID;
  - documents: kind, number, expiry, how each stands (valid, expiring, expired, no expiry) and the days left.
  - The page has its own loading, error and empty states (no documents on record).
- **Decisions made while building it:**
  - **There is one route and it is a GET.** No route changes the record from the portal: a POST, PUT, PATCH or DELETE on it is a 404, and a test counts the routes. The partner guard also refuses a write to a vendor from a partner's request.
  - **Every field is listed.** The record itself is never passed on, so what is not listed does not leave: the company's notes, the opening balance, the warranty months, who changed the standing and when, a document's file, link, note and who added it, and the encrypted account number (never read from the database, and there is no route to reveal it).
  - **The staff's reason for holding or blocking a vendor is not shown to the vendor.** The "Why" box of the staff dialog is a note for staff and never says the vendor reads it. The vendor is told the standing and to ask the company. Staff still read the reason.
  - **Its own record only.** The partner guard holds the read to the vendor's own record, so another vendor's is not reachable, whatever `vendorId` the request carries.
  - **Who reads it:** the rule is open to every vendor role, like the overview and the account page. The credit terms and the bank details come back null without "Money: see", the same trimming as the overview's credit tile. Staff, a distributor and a request with no token are refused.
- **A cancelled cheque stays one:**
  - Changing a cheque's kind is refused for everyone (422, "Remove this cheque and add the document again"), with nothing changed and nothing audited. Sending its own kind again is fine. A paper that is not guarded still changes kind among the others.
  - Giving another paper the cheque kind needs vendors.edit, checked in the service as well as on the route (403), and the paper is guarded from then on.
  - What is guarded is a stored mark on the document (`guarded`), set when it is added as a cheque or given that kind and never cleared; the stored kind alone never decides. Every path reads it: the staff list, opening the file, the audit lines, the expiry notices, removing a document and the portal profile. A guarded paper's number is empty in the portal, and its file is never in a list.
  - A file replaced on a guarded paper is audited as "a new file", not by its name, which can carry the account number.
  - **Papers saved before the mark existed** have none, and are settled once, the first time they are read (the staff list, opening one, removing one, the portal profile) and in the daily expiry job. A cheque is guarded; so is a paper of a kind the vendor's audit trail says a cheque was given, when the paper was already there then. That can guard another paper of the same kind on the same vendor: a deliberate choice, so that nothing that was a cheque stays open. A number a paper had before it was given the cheque kind stays in its earlier audit lines, because it was not secret then.
  - The staff documents dialog locks the Kind select of a guarded paper and says why.

**L2: the order-status race, and what a short-closed order owes** (4) **(built).** Code: in `backend/src/modules/procure/`: `models.js` (the order's `statusRev` and `statusStaleAt`, an index on the stale flag, and an index on a claim's order), `service.js` (refreshOrderStatus, settleOrderStatus, refreshShortOrders, cancelOrder, receiveGoods, billOrder; `ORDER_BUSY`), `claims.js` (closeShort), `payments.js` (orderMoney, progressOf, billValue, unbilledValue, notComingValue), `journey.js` and `credit.js`; `billing-plus/purchases.js` (a bill cancelled or deleted). Screens: the Buying order sheet (`frontend/src/features/billing/tabs/BuyingTab.tsx`) and the order journey (`OrderJourney.tsx`). Tests: 20 in `phase-l-orders.test.js`, 12 for the race and 8 for what is owed.
- **The status is held by a revision counter.** The order counts every change to what its status is worked out from (goods received, a bill recorded, cancelled or deleted, a shortage closed as not coming, the order cancelled). `refreshOrderStatus` counts the revision, reads it, then reads the records and works the status out, and writes it only if the revision is still the one it read, counting it again in the same update. Any other change counts before it works its own answer out, so an answer worked out from records read before that change is dropped at the write and worked out again. The count is never in a reply, and an order made before it reads as 0.
  - **Every writer goes through it.** Receipts, claim replacements included, save the order and then refresh inside the same transaction, where before they wrote a status worked out before the save, which could overwrite a bill or a cancel made at the same moment. Bills, bills cancelled or deleted and a shortage closed already ended in a refresh, which now counts first. Cancelling an order is one update that needs the order still open and nothing received, and counts: goods that arrive during a cancel win, and the order is never cancelled over them (409, "Goods have arrived on this order").
  - **A busy order gives up loudly.** After 15 tries, with a short random wait between them, it throws 409 `ORDER_BUSY` rather than leave a status that may be wrong. Inside a transaction, the receipt's, the whole change is undone with the error. Outside one, the order is flagged (`statusStaleAt`).
  - **A change that already went through does not fail.** A bill recorded, a bill cancelled or deleted, and a shortage closed as not coming call `settleOrderStatus`: when the order is too busy to settle, they go on with their advance, audit line and notice to the vendor, and the job puts the status right. The 6-hourly job (`procure.shortOrders`) now also works out every flagged order and takes the flag off, unless it was flagged again while it looked; it goes on past one stuck order and fails loudly at the end. A job's look counts nothing (`bump: false`). It uses a flag rather than reading every order, to keep the job cheap.
  - **Proof.** The tests hold a write between its read and its write: a bill held while the order's other bill is cancelled, and a cancel held while goods arrive. When the build put the old logic back in a scratch copy of the backend, both failed (the first left the order billed while its records said received; the second cancelled an order with goods on it), and both pass now. Stress runs of the same races (12 rounds of a bill against a cancelled bill, 8 of a shortage closed against a cancelled bill, 10 of goods against a cancel, with `Promise.all`) are kept as regression tests, but the bill-against-cancel runs also passed on the old code, because the window is a few microseconds: the held tests are the proof.
- **What a short-closed order owes** (`orderMoney`, the one place, read the same by the order sheet, the list, the journey, the vendor's portal, the payment guard, committed credit and the finance accounts):
  - Goods closed as not coming are not owed, and what has arrived and is not billed yet is, valued as the bill for it would be: the order's prices, GST and the rupee rounding, as `billOrder` makes it. With nothing billed, the order owes the goods actually received; with nothing received, nothing.
  - Some goods closed and the rest still to come: the order's total less what is closed, never less than what is billed. Nine of ten came and the tenth is closed: nine are owed, whether billed or not. Five of ten came and two are closed: eight are owed. An order still waiting for goods, a fully billed one and a cancelled one owe what they did.
  - Shortage claims are now read for every order that is not cancelled, where before only partly received orders had them, which is why a closed-short order marked received showed its whole total.
  - The money carries a new `notComing`: what the closed goods are worth. In the journey, "to recover" (money paid beyond what is owed) now applies as soon as nothing more will come, not only after it is billed.
  - The order sheet and the journey each say, once, "₹X of the order is not coming, so it is not owed", so "To pay" does not look wrong beside "Order".
- **Decisions made while building it:**
  - `declineVendorOrder` (`partners/service.js`) cancels an order without counting. That is safe: its update matches only an open order with nothing received, and a refresh never overwrites a cancelled order.
  - A shortage claim needs a goods receipt, so "nothing received and everything closed as not coming" cannot happen through the API. The rule (owed 0) is in `orderMoney`, and tested by writing the closed claim straight into the database.
  - A busy order inside a receipt's transaction fails the whole receipt with 409 `ORDER_BUSY`, which is intended: nothing is committed then. It has no test, because the test's simulated interference would wait on the transaction's own lock.

**L3: the barcode edge cases** (6) **(built).** Code: `backend/src/utils/barcode.js` (barcodeKey, otherReadings, barcodeKeys, barcodeBranches, closestReading, barcodeNote), `models/barcode-key.js` (new: the schema plugin that keeps the keys), `models/crm.js` (the Product's `barcodeKeys` and its unique index), `services/barcode-keys.service.js` (new: keyProducts and ensureBarcodeKeys), `server.js` (the start-up pass), `modules/billing-plus/index.js` (the job `billing.barcodeKeys`), `services/billing.service.js` (productFilter, listProducts, productByBarcode, assertBarcodeFree, createProduct and updateProduct), `validators/index.js` (`product.barcode`), `modules/billing-plus/csv.js` (the import's clash check and notes) and `modules/partners/portal.js` (catalog). Screens: the product form (`frontend/src/features/billing/product/ProductForm.tsx`), the import centre (`ImportCenter.tsx`) and `product/scan.tsx` (sameCode), with `lib.ts` and `types.ts`. Tests: 27 in `phase-l-barcodes.test.js`.
- **The database holds one product per barcode.** Each product keeps `barcodeKeys`: its barcode in the one kept form in capitals, then the other reading of the same number. A unique index on the company and the keys, among products not deleted, refuses a second product that shares any one of them. So "abc-1" and "ABC-1" cannot both exist even when two saves race: exactly one wins and the other gets the friendly 409 ("The barcode X is already on …"). The friendly check stays for the message; the index is what holds. The keys are never in a reply.
  - **They follow every way a product is written:** save, create and insertMany, updateOne, updateMany and findOneAndUpdate (`$set`, `$setOnInsert`, `$unset` or plain fields), replaceOne and findOneAndReplace, and bulkWrite. An update pipeline that touches the barcode is refused, because it cannot be followed.
  - **Products already there are keyed without a restart.** At start-up (`ensureBarcodeKeys`, from `server.js`) the unique index is made first, while no product has keys, then every product with a barcode is keyed, oldest first. The old index on the barcode as typed (`tenantId_1_barcode_1`) is dropped only when no product with a barcode is left without keys. A job (`billing.barcodeKeys`, every 6 hours) keys what an older server wrote since without keys. Both are safe to run again and again, and a product without keys is still found by its barcode as typed until it is keyed.
  - **When two live products already clash** (saved at the same instant before the index existed), the one that holds the keys keeps them and the other is left without. Each start and each job run names the pair in the log, for a person to give one of them another barcode: which keeps the code is theirs to say. While a pair exists the old index is kept, on purpose.
- **A code valid as both an EAN-8 and a UPC-E** stays stored as the EAN-8. It is found by either reading, in the look-up, the product search, the list's exact match first, the dealer catalogue and the CSV import. Saving a code whose other reading another product holds is refused (409) naming how it is kept there ("… as 12345106 (the same number written the other way)"), in both directions, and also for two EAN-8s that read as the same UPC-A. The scan screens' `sameCode` matches either reading too.
- **Hyphens taken out of a numbered label:** the form's barcode is kept as typed until the save, and a label such as "2024-0004", whose digits are a valid EAN-8, is saved as "20240004". The saved product comes back with a `warning` that says what was kept and how to keep the label as typed (add a letter: "L-2024-0004"). It is on that save's reply only, and the save is never refused for it. The product form shows it as a toast, and the CSV import's preview and result carry it as a note on the row, shown by the import centre.
- **Decisions made while building it:**
  - Which product keeps a code when keys clash is: the one already keyed, else the older.
  - A list's exact-match-first and a scan prefer the product kept under the code itself, then the one under its other reading.
  - The check for a leading 0 cut off by a spreadsheet stays in the import only (the K2 item stands).

**After phase L: the first browser check, and what it fixed.** The screens of phases J, K and L were opened in a real browser (Chromium, driven by Playwright) on a throwaway local copy: the API on an in-memory database with the demo company, never the live one. Four agents went through the order and journey screens, the vendor screens, the product and barcode screens and the partner portals, and four skeptics tried to refute what they found. About 45 findings were reported and about 40 held; five were judged by design (for example the 12-hour signed document links, which every document link in the app uses). What held was fixed in the same pass, except what "Not done in phase L" below still names:
- **Two real bugs:**
  - **A vendor's own notes were erased by editing the vendor.** The balance figures were returned under a key `notes` (the credit-note total) that overwrote the vendor's `notes` text, so opening Edit and saving wrote the number's place over the note. The key is now `noteTotal`. **Live data may have lost vendor notes this way**: the audit log does not record notes, so it cannot say which. A person should look at the vendors that had notes.
  - **The staff page of a distributor listed other distributors' dealers.** `tradeBalances` carried a second `sellerId` key that replaced the first, so the dealers' balances were not held to the distributor. Fixed, with a test (`partners-browser-fixes.test.js`).
- **A distributor's forwarded claim lost its event.** The partner guard refused the `BusinessEvent` save and then its dispatch, so `partner.claim_changed` never reached the customer's page. `emitEvent` and `dispatchOne` now run as the company; the test checks the event is saved and handled.
- **Impossible dates.** About 15 endpoints answered 500 on a date such as 2027-02-30 and about 30 silently rolled it over (to 2 March). One strict `ymd` in `validators/index.js` now refuses it with 422 ("Enter a real date"), and about 27 source files use it (`tests/dates-real.test.js`, 9 tests, which fail when the change is reverted).
- **Money and orders:** an advance paid on an order that was then closed short now shows what is to be returned or set against a later bill (`toRecover`) on the order's money panel and in the vendor's own portal.
- **Screens:** a blocked vendor is offered no login (the access page is told `blocked`); the vendor form's bank-detail errors name the field; the saved column choice of a table remembers which columns it has seen; a segmented control scrolls the chosen option into view; the partner portal tables scroll sideways with a cue; the barcode scan on the partner line editor searches first, so a numeric SKU still works.
- **Menu and theme (asked for afterwards):** the Super Admin's sidebar files Partner prices, Partner Rewards, Finance & Credit and the Reports centre under Partners as an open-and-close group (the icon-only rail and the phone "All pages" sheet keep them together); the vendor, distributor and dealer portals have the same light/dark switch as the staff app in their top bar. A person who cannot see Partners still gets each of these pages on its own.
- **Run:** the full backend suite passed on the code of the fixes (119 files, 1,128 tests, 1,643 seconds), the backend lints clean and the frontend type-checks and builds. The vendor access assertion above was added afterwards and run on its own. A second browser pass followed; it is the next section.

**After phase L, the second browser pass, and the Helper.** A second pass in a real browser (the portals end to end, the lower roles, the Import Centre, the serial boxes at a receipt, the transfer dialog, the keyboard and the dark theme) first re-opened all 43 fixes of the first pass (all fixed, no regression) and found 23 new problems (skeptics confirmed 22; one, portals2-9, was a decision). They were fixed, reviewed, and then re-opened in the browser on a rebuilt copy: **all 26 items passed (23 findings and three follow-ups)**.
- **Fixed:** the vendor page's Overview stays inside its dialog on a phone; a negative rupee tick on the dashboard chart reads like the others (−₹3.0L); a crore-size figure in a tile is set a size smaller so it is not split in the middle (a phone, and 1024 to 1279 px for the 4- to 6-column tile grids); Finance > Credit accounts and the staff report no longer scroll the whole page sideways (a hidden header text sat outside a non-positioned scroll box); the vendor portal's tables, and a distributor's dealers, stack as cards on a phone; the portal's bottom bar sizes each item to its label; an impossible date in the address bar (2027-02-30) falls back to the page's usual range on Payments, Accounts & timeline, the Staff report, Field Visits, To-do and Leads; a vendor document's half-typed Expires on date blocks Save ('Enter a real date'); a scan into the product barcode box replaces the old code and two joined barcodes are flagged; each vendor bank box the server complains about is marked and described; the saved column choice of a table is read as it was written; money wording: 'credit' and 'paid ahead' (never a negative Owed), 'To return to us' for an advance on a cancelled or closed-short order, a closed-short order says how much did not come; due dates written into notes, notices, reminders and the AI call brief are the India-time day; the partner list counts shortages apart from returns ('1 return', '2 shortages'); a vendor role with Orders:see but not Money:see gets no payment figures from the API; the blocked vendor's login panel and the dealer statement's first supplier.
- **A decision (portals2-9):** an order's own value stays with Orders: see; paid and billed money is Money: see (test in partner-staff.test.js).
- **Found by the re-check and fixed:** the staff report's sideways page scroll at 390 px; a long login email running under its badge and Switch off button in the partner sheet and the vendor's portal panel; tile sub lines cut with an ellipsis (now wrapped); '1 returns' and '1 shortages'.
- **Left as they were:** Finance > Credit accounts keeps its in-box scroll with a cue (no stacked cards); the Items tables on a vendor order or bill are not stacked; a 20-character figure (over ₹100 crore past a limit) and a 15-character figure at 320 px can still wrap; the vendor portal Overview's two tables scroll inside their boxes on a desktop; the staff VendorCredit line words the vendor's gross advance differently from its tile.
- **The demo seed on the first of a month.** The full backend suite failed once, on 1 January 2027 (`attendance-extra`, 'demo seed'): the seed picked the company's special-leave days from the month before, and on the 1st nearly every day of it held somebody's request, so no day was free; and the attendance overview of the new month has no working day yet. The seed now falls back to the last free day, then any working day, and the test reads the month before for 'present'. It was a date edge in test data, not a product fault.

**The Helper (bottom left).** A round button, in the sidebar's foot on a desktop and floating above the tab bar on a phone (a portal or the customer pages, which have no sidebar rail, show it everywhere), opens a panel that explains **the whole process of the account that is signed in**, stage by stage, with an Open button to the real page. It is one guide per kind of account: staff (including the HR and the Super Admin, whose Platform stage opens only for the platform owner), vendor, distributor, dealer and the end customer's My pages (signed in or not). A stage a login cannot open (its role, its plan) stays in the list, dimmed, with who does it. Files: `frontend/src/features/helper/` (`Helper.tsx`, `Chat.tsx`, `StageDetail.tsx`, `ask.ts`, `accounts.tsx`, `types.ts`, `journeys/<kind>.ts`), the shells mount it (`AppShell`, `PortalApp`, `CustomerApp`), `store/ui.ts` keeps it and the Mango panel from being open together (on a phone each hides the other's round button).
- **Content:** written from the real code by five drafting agents (one per account kind), then checked by five agents against the screens (every label, route and claim), four agents against the access rules (what each stage's Open needs, against the menu and the portal roles), and one agent that made the five guides agree with each other at every hand-off (vendor to company to distributor to dealer to customer). It holds no figure that the app works out. Content change log and what was left undecided are in the workflow journal of that run; the cross-check's open points: the staff guide starts with 'Every day' rather than with setup; the vendor's Sales-through stage could sit nearer the end; a Claims page text says the Super Admin approves a debit note while the code approves it at once for anyone with settings.manage (the guide follows the code); a rejected vendor payment is reversed and the vendor is not told.
- **Ask:** a question box (the 'Ask a question' tab, a chat view). It is **not a language model**: it finds the stage of that account's guide that answers (the Help panel's matcher for spelling mistakes and short forms, plus 'ask' words each stage carries for how people say it, a rarer word weighing more, and a phrase of the stage said in full settling a tie) and shows its steps and Open button, with 'What comes next' and the near stages. It never shows another account's pages and never invents a step; what it does not find it says so, and offers the closest stages (staff also get 'Ask Mango' for questions about their own records). It can answer 'what next' after a stage and 'which pages can I open'. On 1,215 test questions written for the five guides (the first 1,085 real, the rest off-topic or about another account), about 94% of the real ones land on the right stage and about 78% of the off-topic ones get no answer; a second set of 350 written blind by other agents after the words were tuned scored lower than the tuned one (about 86% to 90%, the customer's guide 75%), which is the honest figure to expect. Where two stages share a word and nothing else tells them apart it may pick the neighbour. If a company wants answers from a language model, that is a separate piece of work (a provider must be configured, and an account's data and permissions must be handed to it carefully).
- **Checked in a real browser (local copy):** staff, Super Admin, vendor, distributor and dealer on a desktop and on a 390 px phone in the dark theme (every Open link opened its page, the panel stays inside the screen, Esc closes it and focus returns), the Ask tab for staff and a distributor, and the customer's pages **signed out only** (a signed-in customer needs a code by SMS or email, and no provider is connected on the local copy, so the signed-in customer pages and their Open links were checked against the app's routes but not opened). `frontend/e2e/helper.spec.ts` (2 tests) passes. The light theme on a phone and the icon-only rail were not separately re-checked.

**Not done in phase L.** This phase closes the plan, so this is plainly what is left: what waits for a person, what has not been run, and what earlier phases listed and no phase has built. The list is not empty:
- **Waiting for a person's decision:**
  - **Two live products whose barcodes clash** (the same code in another case, or two numbers that read as one), saved before the index existed, cannot both have keys. A person has to say which keeps the code. No such pair is in the test data, and the live data has not been checked.
  - **A vendor does not read why the company held or blocked it.** If the company wants that, it needs its own vendor-visible field, clearly labelled in the staff dialog. It was not built.
  - **An older paper that was a cheque and was re-labelled before this phase** stays guarded, and so can another paper of the same kind on that vendor. The only way to unguard one is to remove it and add it again. A manual unguard is not built.
- **Not run, only type-checked or tested in the test database:**
  - The screens of phase L were opened in a browser only on the local copy (see the section above), and the frontend has no tests; the end-to-end specs (`frontend/e2e`) were not run after the label changes in `billing-inventory.spec.ts`. Nothing was opened in a browser against the live site.
  - The jobs `billing.vendorDocs`, `procure.shortOrders` and `billing.barcodeKeys` and the start-up pass `ensureBarcodeKeys` have not run against the live database.
- **Left as they were by the date fix:** the list filters that are not validated (`GET /tasks?date`, `/billing/docs?from&to`, `/payments?from&to`); the HR dates (date of birth, joining date, holidays, vacancies, projects), which still answer a generic "Invalid input" for a bad value; and the device timestamps, which stay `z.coerce.date()`.
- **Known limits, kept on purpose:**
  - After an order gives up (`ORDER_BUSY`) its status can stay wrong for up to 6 hours, until the job runs or the next change to that order. It is flagged and logged, and it is rare.
  - The start-up pass drops the old barcode index on the first start on each database. A server still running older code during a rolling deploy has no race protection on barcodes for the minutes until it is replaced.
- **Left from phase K:** nothing. The vendor portal's order list ("all" received for an order closed short) and the product form's vendor picker (keeps the product's own vendor) were fixed at the close of phase L.
- **Left from earlier phases, as their sections say:** a product has one photo; the serial boxes check a barcode only on Enter or a camera read; the partner line editor's serial boxes cost one catalogue search per new code; an 11-digit number is Code 128 text on the product form; an edit of a credit note that changes its goods drops the round-off; the Returns and shortages report's rows show the note's full amount; a unit on a shortage that is no longer the company's when decided is neither missing nor found; a link to a request older than the latest 100 opens with nothing marked.

## Rules every phase keeps

- **What keeps working:** what works today keeps working, and existing records are not rewritten to fit.
- **Where access is enforced:** every restriction is enforced in the API and the database query, and has a test.
- **Money and stock:** when they touch two parties, they are written in one MongoDB transaction.
- **Honest outcomes:** nothing is reported as sent, paid, verified or delivered unless it was.
- **Test data:** none goes into the live database.
