# Database schema (MongoDB / Mongoose)

The models live in `backend/src/models/core.js` and `backend/src/models/crm.js`. Money is stored as **integer paise**. Calendar dates that have no time of day (follow-ups, to-dos) are stored as `YYYY-MM-DD` strings in the organization's local time zone, IST.

## Common plugins (`models/plugins.js`)

| Plugin | Behaviour |
|---|---|
| `tenantPlugin` | Adds a required, indexed `tenantId`. Every find, update, delete, count and aggregate must be scoped to a tenant: inside a request, the tenant from the session is injected automatically through AsyncLocalStorage. A query naming a *different* tenant throws. An aggregate must start with `$match: { tenantId }`. Only explicit `crossTenant: true` calls (login lookup, platform admin) bypass it |
| `softDeletePlugin` | Adds `deletedAt` / `deletedBy`; deleted records are hidden from queries by default |
| `toJsonPlugin` | Exposes `id`, and strips `_id`, `__v`, `passwordHash` and `deletedBy`. Also applied to note subdocuments |

## Platform & identity

**Tenant:** `name`, `slug` (unique), `status` (active | suspended), `plan` (trial | starter | growth | enterprise), `settings`:
- `currency`, `timezone`
- `gstin`, `legalName`, `address`, `state`
- `pincode`, `altPhone`, `pan`, `cin`, `udyam`: what the supplier-format invoice and the ledgers print about the company. All optional; a paper prints only what is saved. A `pan` must be the one inside the `gstin`, and a `gstin` must agree with a saved `pan`
- `phone`, `email`, `invoiceTerms`
- `leadSources[]`, `issueTypes[]`
- `leadAutoAssign` (off | round_robin), `rrCursor`
- `invoiceFormat` (number, 1): the print format this company was brought to. A company made before the tax invoice became the default, and still on Classic, is moved to the tax invoice once at start-up (`services/invoice-format.migration.js`)

**Role:** `key`, `name`, `system`, `scope` (all | team | own), `permissions[]` (`module.action`).
- Unique index: (tenantId, key).

**User:**
- `name`, `email` (globally unique among non-deleted users), `phone`, `passwordHash` (bcrypt)
- `roleId`, `managerId` (for team scope), `platformRole` (superadmin)
- `status` (invited | active | disabled), `emailVerified`, `title`
- `lastLoginAt` (wrong passwords are counted and locked per email and address in `SignInLock`, not on the user)
- `prefs` (theme, language, lastDigest)

**Session** (refresh tokens):
- `userId`, `family`, `tokenHash` (SHA-256, unique), `expiresAt` (TTL index)
- `revokedAt`, `replacedBy`, `ip`, `userAgent`

**OneTimeToken:** `userId`, `purpose` (verify_email | reset_password | invite), `tokenHash`, `expiresAt` (TTL), `usedAt`.

**LoginEvent:** `userId`, `email`, `success`, `reason`, `ip`, `userAgent`.

**Counter:** (tenantId, key) → `seq`. Used for lead numbers, ticket numbers and per-type, per-financial-year document numbers.

**AuditLog:** `userId`, `userName`, `action` (e.g. `lead.stage`), `entity`, `entityId`, `summary`, `changes`, `ip`.

**Notification:** `userId`, `type`, `title`, `body`, `link`, `readAt`.

## CRM

**Customer:**
- `name`, `company`, `email`, `phone`, `whatsapp`, `gstin`, `address`, `city`, `pincode`, `state`
- `tags[]`, `ownerId`, `sourceLeadId`, `custom` (map), `notes[]`
- Indexes: (tenantId, phone), (tenantId, email), (tenantId, name).

**Lead:**
- `leadNo` (unique per tenant), `title`, `firstName`, `lastName`, `company`, `email`, `phone`, `whatsapp`, `location`
- `source`, `industry`, `interest`, `value` (paise), `priority` (Hot | Warm | Cold)
- `stage` (New Enquiry, Contacted, Site Visit, Quotation, Negotiation, Closed Won, Closed Lost), `score` (0–100, worked out on save from the stage and priority, see `utils/leadScore.js`; `npm run leads:rescore` updates leads saved before), `followUp`, `lostReason`
- `assigneeId`, `ownerId`, `tags[]`, `custom`, `notes[]`, `history[]` (from, to, by, at, note)
- `convertedAt`, `customerId`, `stageChangedAt`

**Service** (ticket or job):
- `ticketNo`, `kind` (Service | Job), `customerId`, `issueType`, `description`, `priority`
- `status` (New, Assigned, In Progress, Work Pending, Awaiting Payment, Resolved, Cancelled)
- `technicianId`, `helperId`, `scheduledAt`, `startedAt`, `completedAt`, `address`
- `charges` / `discount` / `paid` (paise), `resolution`, `cancelReason`, `createdBy`, `notes[]`, `history[]`

**Product:** `name`, `sku` (unique per tenant when set), `hsn`, `category`, `unit`, `price` (paise, excluding GST), `gstRate` (0, 0.25, 3, 5, 12, 18 or 28), `active`.

**BillingDoc:**
- **Identity:** `type` (quotation | proforma | invoice | challan | credit_note), `number` (e.g. `QT/2026-27/0004`, unique per tenant and type), `seq`.
- **Dates:** `date`, `dueDate`, `validUntil`. A `dueDate` typed on an invoice or a pro forma is at most 30 days after `date`; an older document may hold a later one. Credit days (`creditDays` on a vendor, a billing profile, a trade link, a purchase order, a vendor quote) are 0 to 30 for anything new or changed.
- **Customer:** `customerId`, `customerSnapshot` (frozen bill-to details: name, company, gstin, address, shippingAddress, `city`, `pincode`, state, phone, email). `city` and `pincode` came later: a document made before them prints without.
- **Links:** `serviceId`, `leadId`, `sourceDocId`.
- **Status:** Draft, Sent, Approved, Rejected, Unpaid, Partially Paid, Paid, Cancelled or Converted.
- **Tax and lines:** `interState`, `items[]` (product, name, description (optional, e.g. serial numbers), hsn, qty, unit, unitPrice, discountPct, gstRate, plus server-computed amount, discount, taxable, cgst, sgst, igst and total), `extraDiscount`.
- **Totals:** `totals` (subTotal, discount, taxable, cgst, sgst, igst, roundOff, grandTotal), `amountPaid`, virtual `balance`.
- **Other:** `notes`, `terms`, `createdBy`, `approvedBy`, `approvedAt`.

**Payment:** `customerId`, `docId`, `serviceId`, `amount` (paise, at least 1), `mode` (Cash | UPI | Card | Bank transfer | Cheque | Other), `reference`, `receivedAt`, `receivedBy`, `note`.
- Recording or deleting a payment updates the document's `amountPaid` and status inside the same transaction.

**Task:**
- `title`, `description`, `date`, `time`, `priority`, `type` (Task | Call | Meeting | Follow-up)
- `assigneeId`, `createdBy`, `done`, `doneAt`, `recurrence` (none | daily | weekly | monthly)
- `related` (kind lead | customer | service, id, label), `remindedAt`

## Supplier-format invoice and ledgers

Details in [modules/billing.md](modules/billing.md). The paper itself is never stored: the server lays one neutral sheet out of these records each time, and the screen and the PDF both draw that sheet.

**Billing settings** (a `Setting` row, key `billing.settings`): `template` is one of `classic`, `modern`, `thermal`, `gst` (tax invoice, GST format) or `supplier` (tax invoice, supplier format). `supplier` prints invoices, delivery challans and credit notes in the supplier format; a quotation or a pro forma still prints as the price sheet, and a purchase bill as Classic.

**Vendor** (besides the fields it had): what the vendor's own tax invoice and ledger print about it:
- `pincode` (6 digits, not starting with 0), `phone2`, `cin` (21 characters), `udyam`
- `invoiceTerms` (up to 1,000 characters), `jurisdiction` (80), `invoiceBankLine` (200): text typed for the paper. The bank line is never filled from the encrypted bank account, and the company pays only to the saved account.
- The vendor's business administrator changes these in its portal, with the name, address, city, contact person, phone and e-mail (`PATCH /portal/vendor/invoice-details`); the company's staff change them in the vendor's form. The GSTIN, PAN, state, bank account and credit are changed by the company only.

**VendorInvoice** (one per dispatch; the vendor's invoice). It was the invoice typed or uploaded with a dispatch; it is now also the tax invoice the vendor makes in its portal. It is made in the portal when `lines` is not empty; a row without lines is a file only, as before.
- Identity: `vendorId`, `orderId`, `shipmentId` (the dispatch), `number` (as written) and `key` (letters and digits only, in capitals), `date` (yyyy-mm-dd), `time` (India time), `amount` (paise, with GST), `fileIds[]`, `purchaseId` (set when the company bills it: the invoice can no longer be changed), `rev` (+1 on every save; a stale edit is a 409), `madeAt`, `madeByName`.
- Made in the portal: `reverseCharge` (Y | N), `interState`, `placeOfSupply`, `orderNo`, `orderDate`, `paymentTerms`, `transport` (name, vehicleNo, station, grRrNo, grRrDate, ewayBillNo), `eInvoice` (irn, ackNo, ackDate, qrFileId: typed in from the vendor's own GST service provider, never made here), `lines[]` (lineId, poLineId, desc, hsn, box, qty, unit, unitPrice, gstRate, taxable, cgst, sgst, igst, total, and the order's own `orderPrice`, `orderGstRate` and the vendor's `why` when they differ), `roundOff`, `totals`.
- Snapshots, so an old invoice never changes when a record does: `issuer` (the vendor as it was when made), `billedTo`, `shippedTo`.
- Indexes: (tenantId, vendorId, key) unique, named `one_invoice_number`; (tenantId, shipmentId) unique where `shipmentId` exists, named `one_invoice_per_dispatch`; (tenantId, orderId). If the database already holds two invoices for one dispatch it cannot build the second index; the server says so in its log, naming the dispatches.

## Vendor Overview: the serial register

A vendor's Overview (`GET /portal/vendor/dashboard`, see [API_DOCUMENTATION.md](API_DOCUMENTATION.md)) and its Sales-through page count the vendor's units (`SerialUnit`, `modules/partners/model.js`) by vendor and by the day they were sold. No field was added to a document.

**SerialUnit** (besides the indexes it had): `(tenantId, vendorId, soldAt: -1)`. `vendorId` is the vendor a unit was bought from and `soldAt` the day it was sold to an end customer. The index serves the totals of one vendor's units (`procure/sales.js`, `unitTotals`) and the units it sold in the last 30 days, so a load of the Overview reads that vendor's units by the index and not the whole register. mongoose builds it when the server starts.

## MangoFlo Guide

Details in [modules/guide.md](modules/guide.md).

**GuideState** (one per person, unique tenantId + userId):
- `mode` (beginner | smart | expert | voice), `voice`, `lang` (en | ta | hi), `welcomedAt`
- `snoozed[]` (key, until), `dismissed[]` (key, at), `walkthroughs[]` (id, step, status, path, updatedAt)

**GuideDay** (one per person per day, unique tenantId + userId + date):
- `date` (YYYY-MM-DD, India time), `items[]` (key, kind, title, priority, recordId, firstSeenAt, state open | done | gone, doneAt, how)

**AiLog** (one per question sent to an AI provider; index tenantId + createdAt):
- `userId`, `provider`, `model`, `page`, `question`, `answerChars`, `ms`, `ok`, `error`. The CRM data sent is not stored.

## Dashboard layout

Details in [modules/dashboard-layout.md](modules/dashboard-layout.md).

**DashboardLayout** (one per Super Admin, unique tenantId + userId; no soft delete, a reset deletes the row):
- `userId`, `version` (1), `widgets[]` (id, hidden, span: 2, 3, 4, 6, 8, 9 or 12 of 12 columns), in the person's order; `createdAt`, `updatedAt`

## Old Data

Details in [modules/olddata.md](modules/olddata.md). All three are per company. OldUpload and LegacyRecord are soft-deleted; OldImport is not (a record of what was read, never removed).

**OldUpload** (one sending; indexes tenantId + status + createdAt, tenantId + uploaderId + createdAt, tenantId + kind + createdAt):
- `uploaderId`, `uploaderName` (becomes "Deleted user" when the account is deleted), `kind` (receipt | invoice | customer | vendor | ledger | other), `partyName`, `period`, `note`, `status` (received | in_review | filed | imported | returned), `returnReason`, `handledBy`, `handledAt`
- `files[]`: `fileId` (FileObject, purpose olddata.file, ref.kind OldUpload), `name`, `ext`, `mime`, `size`, `sha256`, `readable`, `readError`, `state` (pending | filed | imported), `filed` (docDate YYYY-MM-DD, partyName, customerId, vendorId, amount in paise, reference, note, by, at), `imports[]` (batchId, mappingHash, target, counts, at, by, undoneAt)

**LegacyRecord** (the read-only register of old invoices, receipts and ledger lines; never the live books):
- `kind` (invoice | receipt | ledger), `date` (YYYY-MM-DD), `number`, `partyName`, `description`, `amount` / `debit` / `credit` (integer paise), `status`, `uploadId`, `fileId`, `batchId`, `row` (row of the sheet), `dedupeKey` (SHA-256 of kind, date, number, party and amount; unique per company while set, removed when an import is undone)

**OldImport** (one reading of one file with one choice of columns; the unique active claim per upload, file and columns makes a commit happen once):
- `uploadId`, `fileId`, `mappingHash`, `target` (register | customers | vendors), `kind`, `status` (running | done | failed | undone), `active`, `by`, `counts`, `totals`, `problems[]` and `notes[]` (the first 100), `doneAt`, `undoneAt`, `undoneBy`

## Partner Rewards: gifts and membership tiers

Details in [CHANNEL_NETWORK_PLAN.md](CHANNEL_NETWORK_PLAN.md) phase F5. Only what phase F5 added is listed; money is in paise.

**RewardGift** (besides the fields it had):
- `purchaseCost`: what one unit cost the company, at least 1 (₹0.01); `null` (the default, and every gift made before) means "not entered", never 0. Staff only: no portal reply carries it.
- `lowStockAt` (whole number, 0 or more, or `null`): people with `rewards.approve` are told once when the free stock falls to it or below. `lowStockTold` (boolean) remembers that they were told, and is cleared when the stock rises above the level again.

**RewardOrder**: `state` can now be `packed` (between `approved` and `dispatched`; optional); `packedAt` is when. A gift that goes with a sale is never packed on its own.

**RewardSettings**: `tierBasis` is `lifetime`, `12m` or `purchases12m` (purchases in the last 12 months, ₹ before GST). Each tier in `tiers` keeps `key`, `name`, `min` (points), `multiplier` and `benefits`, and can have `minValue` (paise of purchases) and, for `distributor` and for `dealer`, its own `min`, `minValue` and `multiplier`. A figure that is not set is the tier's own, so tiers saved before need no migration. `pointValue` (paise, 1 to 100000, default `null`) is what the company says one point is worth: the rewards reports show rupees only when it is set, and no value is guessed. It is set in Partner Rewards › Settings (`PUT /rewards/settings`, in rupees).

**RewardAccount**: `purchases12m` (paise) and `purchasesAt` are the partner's purchases of the last 12 months as the job `rewards.tiers` last worked them out (for tiers reached on purchases); `tierKey` and `tierAt` are the tier the partner was last told of and when (a change sends one notice).

**Campaign audiences and notices.** `RewardCampaign` also keeps `filters` (`states`, `cities`, `tiers`, `boughtMin` paise with `boughtDays`, `soldMin` paise with `soldDays`, `productIds`, `brands`, `productDays`; absent when nothing narrows it), `reached` and `reachedAt` (the partners a filtered campaign was given on the day it started), `alsoEmail`, `notify` (campaigns made since this feature are announced) and `announcedAt`. `RewardCoupon` and `RewardGift` made by staff have `announce: true`. **RewardNotice** (unique `tenantId` + `kind` + `refId` + `partnerId`): `kind` (campaign | coupon | gift), `refId`, `partnerId`, `told` (portal logins that got it in the app), and for a campaign with email `email` (pending | sending | sent | failed | not_set_up), `emailNote`, `emailAt`. It is written before anything is sent, so nobody is told twice; it goes with the billing data.

**Point expiry and the early-payment bonus.** `RewardSettings` also keeps `expiryMonths` (6 to 120, or `null`: never) and `expirySince` (the India day, `YYYY-MM-DD`, it was switched on). `RewardRule` has `kind` (`purchase`, the default, or `early`) and `withinDays`; a `RewardAward` of an early rule has `key` `e:<ruleId>`, `line` -1 and `withinDays`. `RewardEntry.kind` adds `expired`. `RewardAccount` keeps `expired` (points lapsed in all) and `expiryTold` (the reminders sent, as `<day>|<stage>`). Points are not stored lot by lot: what lapses is worked out from the ledger, oldest first (`modules/rewards/expiry.js`), so no migration was needed and running the job again changes nothing.

**Freeze, points for many, reversal and the second person** (`modules/rewards/accounts.js`). `RewardAccount` keeps `frozen` (boolean, default `false`) with `frozenAt`, `frozenByName` and `frozenReason` (unset on unfreeze). `RewardEntry` keeps `batchId` (`BP-00001`: entries given to several partners at once), `reversalOf` and `reversedBy` (the two lines of a reversal name each other; a unique index on `tenantId` + `reversalOf` lets a line be reversed once). `RewardSettings.approvalLimit` (1 to 1,000,000, or `null`: off). **RewardAdjustment** (points by hand above that limit): `partnerId`, `points` (signed), `qualifying`, `reason`, `batchId`, `reversalOf`, `state` (pending | approved | rejected | withdrawn), `requestedBy`, `requestedByName`, `decidedBy`, `decidedByName`, `decidedAt`, `decisionReason`, `entryId` (the ledger line an approval made). A unique index allows one pending reversal of a line. Nothing moves until a different person approves; all of these are new optional fields or a new collection, so no migration was needed, and the adjustments go with the billing data.

**Coupons bought with points and coupons the company pays for** (`modules/rewards/coupons.js`, `coupon-funding.js`). `RewardCoupon` also keeps `fundedBy` (`seller`, the default, `company` or `shared`) with `companyShare` (percent), `purchases` (`both`, `credit` or `full`), `pointsCost` and `claimDays` (an offer partners buy; its `used` counts the times it was bought), and on a bought coupon `offerId`, `paidPoints` and `claimEntryId` (the ledger line that took the points). A use (`RewardCouponUse`) of a company-funded coupon on a distributor's sale also keeps `companyShare` and `owed` (paise), and once staff mark it settled `settled` (`at`, `by`, `byName`, `method` `credit_note` or `payment`, `reference`, `note`, `amount`), written once. A partial index (`owed_to_distributors`: `tenantId`, `sellerId`, `at`, only where `owed` > 0) serves the list. Returns and cancellations are not written on the use: what is still owed is worked out from the sale and its return notes when it is read. All the fields are new and optional, so no migration was needed.

**Sales targets: rewards, group and payment targets** (`modules/rewards/targets.js`). `RewardTarget.basis` also takes `group` (a distributor's purchases with its dealers', each while it was its dealer) and `collection` (money received from the partner: a value target of all money, counted from verified payment checks only). `rewardType` (`points`, the default and every earlier target, `coupon`, `gift` or `benefit`) with `reward` (`couponKind`, `percent` or `amount` paise, `maxDiscount`, `minValue`, `days`, `where`; `giftId`, `giftName`, `qty`; `benefit`); `points` is 0 unless the reward is points. Once reached: `rewardState` (`given` or `owed`), `rewardRef` (`couponId`, `code`, `couponTo`; `orderId`, `orderNumber`) and for a benefit `fulfilledAt`, `fulfilledByName`, `fulfilNote`. The close is one conditional update inside the transaction that gives the reward, so it is given once. All new fields are optional, so no migration was needed.

## Transactions

MongoDB transactions require a **replica set** (Atlas, the compose `mongo` service with `--replSet`, or the in-memory replica set used in development and tests). These operations run inside transactions:
- Organization registration.
- Lead conversion.
- Customer merge.
- Payment record and delete.
- Quotation-to-invoice conversion.
