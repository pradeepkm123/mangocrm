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
- `phone`, `email`, `invoiceTerms`
- `leadSources[]`, `issueTypes[]`
- `leadAutoAssign` (off | round_robin), `rrCursor`

**Role:** `key`, `name`, `system`, `scope` (all | team | own), `permissions[]` (`module.action`).
- Unique index: (tenantId, key).

**User:**
- `name`, `email` (globally unique among non-deleted users), `phone`, `passwordHash` (bcrypt)
- `roleId`, `managerId` (for team scope), `platformRole` (superadmin)
- `status` (invited | active | disabled), `emailVerified`, `title`
- `lastLoginAt`, `failedLogins`, `lockedUntil`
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
- `name`, `company`, `email`, `phone`, `whatsapp`, `gstin`, `address`, `city`, `state`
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
- **Dates:** `date`, `dueDate`, `validUntil`.
- **Customer:** `customerId`, `customerSnapshot` (frozen bill-to details).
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

## MangoFlo Guide

Details in [modules/guide.md](modules/guide.md).

**GuideState** (one per person, unique tenantId + userId):
- `mode` (beginner | smart | expert | voice), `voice`, `lang` (en | ta | hi), `welcomedAt`
- `snoozed[]` (key, until), `dismissed[]` (key, at), `walkthroughs[]` (id, step, status, path, updatedAt)

**GuideDay** (one per person per day, unique tenantId + userId + date):
- `date` (YYYY-MM-DD, India time), `items[]` (key, kind, title, priority, recordId, firstSeenAt, state open | done | gone, doneAt, how)

**AiLog** (one per question sent to an AI provider; index tenantId + createdAt):
- `userId`, `provider`, `model`, `page`, `question`, `answerChars`, `ms`, `ok`, `error`. The CRM data sent is not stored.

## Transactions

MongoDB transactions require a **replica set** (Atlas, the compose `mongo` service with `--replSet`, or the in-memory replica set used in development and tests). These operations run inside transactions:
- Organization registration.
- Lead conversion.
- Customer merge.
- Payment record and delete.
- Quotation-to-invoice conversion.
