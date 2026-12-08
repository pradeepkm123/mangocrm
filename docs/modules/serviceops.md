# Service operations (`serviceops`)

Field work on service tickets. It covers:
- the technician's dashboard and My Jobs;
- the job workflow on a ticket;
- job material and material issues;
- warranty and service cases with W&S vendors (`ServicePartner` in the code);
- crew stats and on-site collections.

The module is plan-gated by the `service` feature.

- **Backend:** `backend/src/modules/serviceops/`. It extends the core service desk (`services/service.service.js`) and adds new Service fields to `models/crm.js`.
- **Frontend:** `frontend/src/features/services/` (`module.ts`, `JobsPage`, `JobWorkflow`, `JobMoney`, `JobExtras`, `IssuesPage`, `Warranty*`, `ServiceSettingsPage`, `CrewPage`, `CollectionsPanel`).

## Workflow

### Start work
- The technician starts work. This records the start time and GPS position (`startLocation`), and pins the customer site on the first visit (`siteLocation`).
- Assigned and Work Pending tickets move to In Progress.
- If location is refused, the user can start without it.

### On site
- Before and after photos: purpose `service.photo`.
- Extra charges.
- Material usage.
- The customer signature, drawn on a canvas and uploaded as a PNG with purpose `service.signature`.
- A customer rating (internal record).
- Mark pending: needs a reason. Resume uses Start again.

### Work done
- Needs resolution notes.
- It is refused while a material request or a discount request is still waiting.
- Material that was issued but neither used nor returned becomes a material issue.
- The ticket then moves to:
  - **Resolved** when nothing is due and no issue is open;
  - **Awaiting Payment** otherwise.

### Charges
- `Service.charges` is the grand total: base service charge + extra charges + charged material (used × rate).
- Material rates are GST-inclusive amounts per unit.
- A technician may raise the base charge but not lower it.
- Changing `discount` through `PATCH /services/:id` needs `services.assign`.

### Discounts
- The technician asks for a discount (`discountRequest`).
- A `services.assign` holder approves it (the amount can be edited) or declines it. Both sides are notified.
- The amount is added to `discount` only when it is approved.

### Collection (`/settle`)
- Uses `billing.recordPayment`.
- Who can record a payment:
  - **Accounts (`payments.create`):** record office receipts.
  - **The technician or helper on the job:** record what they collected on site. This creates a `FieldCollection` that stays "with collector" until accounts confirm the hand-over (Payments → Service collections).
- A fully paid ticket in Awaiting Payment resolves automatically, unless a material issue is open.

### Work bill (`/workbill`)
- Creates a GST invoice through `billing.createDoc` from charged material, extras and the service charge. Unit prices are back-calculated from GST-inclusive amounts.
- Earlier payments on the ticket are linked to the invoice.
- `Service.billDocId` points to the invoice.
- If the invoice rounds to the rupee, the ticket total follows the invoice.
- Only one live invoice is allowed per ticket.

### Previous jobs and sharing
- Previous jobs: other tickets of the same customer.
- Job report: a plain-text summary shared through a `wa.me` click-to-chat link. No provider is needed.

## Materials and issues

### Request and issue
- A technician (`materials.use`) requests material: a catalogue product, a typed item, or "bought on site".
- The store (`materials.approve`) issues it through `moveStock(kind: 'job_issue')` into the technician's custody, or declines it.
- The store can also issue directly.

### Usage and returns
- Usage is recorded per line.
- Returns go back into stock through `moveStock(kind: 'job_return')`.

### Material issues
- At Work done, each line with quantity still outstanding becomes a `MaterialIssue`.
- The technician or helper gives a reason: will return, lost, damaged or used extra.
- Receiving the quantity back closes the issue (outcome: returned).
- Otherwise a `materials.approve` holder decides:
  - **Write off:** closes the issue with no deduction.
  - **Salary deduction:** split by amount between the technician and the helper, through `addPayAdjustment(kind 'deduction', month = current)`. This closes the issue.

### Guards (`statusGuards` in `service.service.js`)
- No Resolved or Cancelled while a material request is waiting.
- No Resolved while a material issue is open.
- No Resolved, Awaiting Payment or Cancelled while unaccounted material is with the technician.
- No change of technician while they hold job material.
- No deletion of a ticket with issued material.

## Warranty & service cases

The UI calls a service partner a **W&S vendor**, and shows Received as "New", In repair as "In progress", With partner as "With vendor" and Back from partner as "Back from vendor". The stored names do not change.

### Case fields
- Customer, optional source ticket, Warranty or Repair (shown as Service).
- Product: item, brand, model, serial, qty, problem, accessories, and a note for the customer (`customerNote`).
- Handling:
  - on site: our engineer;
  - off site: a `ServicePartner`, with a docket/RMA number.
- Transport log, with each leg: from customer, to vendor, back from vendor, to customer. Entries can be edited and removed. Vendor legs are accepted only for off-site cases with a vendor.
- Charge to the customer: free or paid.
- Vendor charge.
- Photos (purpose `warranty.photo`) and voice notes (`warranty.voice`). The desk, the case engineer or whoever opened the case adds them; `warranty.edit` removes them. Both are logged.
- `createdBy`: shown as "From the engineer". Technicians hold `warranty.create` (permission catalogue v3), so they can open a case from their ticket. They still see only cases where they are the engineer or the creator.
- History.

### Status flow
- Main path: Received → In repair (our engineer) or With partner → Back from partner → Awaiting customer → Delivered → Closed.
- "Give to vendor now" on a new case starts it With partner, with `sentOn`.
- Close and Cancel are allowed from any open status. Each needs a reason and where the material is (`materialAt`: with us, returned to customer, with the vendor), shown as the final note, e.g. "Closed: reason · material with us". A Delivered case defaults to "returned to customer".
- Closing with money still due needs `confirmDue: true`; without it the API answers 409 with `customerDue`.
- Converted: set when the case becomes a service visit. It is terminal.
- Tiles count every status from one aggregation. They also count `ready` (Back from partner + Awaiting customer), `open`, `closed` (Closed, Cancelled, Converted), `all` and `overdue`.
- Sending to a vendor sets `sentOn` and `expectedBackOn`. The expected date uses the vendor's turnaround, or else the `overdueDays` setting (default 15).

### Money
- Customer payments go through `billing.recordPayment` (customer-level payment).
- Vendor payments are this module's own `PartnerPayment` rows.
- Vendor balance = opening balance (what we owed before the CRM) + vendor charges − payments.

### W&S vendor GSTIN
- The GSTIN is checked for format, GST state code and check digit (`gstin.js`, mirrored in `ops.ts`). The state is filled from the first two digits.
- The legal name and address come only from a GST data provider set with `GST_LOOKUP_URL`, `GST_LOOKUP_KEY` and `GST_LOOKUP_KEY_HEADER` (see `.env.example`). Without one, `GET /warranty/gstin/:gstin` returns `provider: false` and nothing else.

### Convert and overdue
- Convert to a service visit creates a service ticket (`services.create`), links it, notes it in the ticket history and sets the case to Converted. Only an open case can be converted, and only once.
- Overdue: a case With partner past `expectedBackOn`. It shows in the Overdue tab.
- The job `warranty.overdue` (every 6 h) sends `warranty.edit` holders one digest per day.

## Endpoints (`/api/v1`)

### My Jobs and the ticket

| Method | Path | Permission |
|---|---|---|
| GET | `/tech/dashboard`, `/tech/jobs?tab&role&q` | services.view |
| GET | `/services/:id/job`, `/services/:id/previous` | services.view |
| POST | `/services/:id/start`, `location`, `photos`, `extras`, `discount-request`, `signature`, `done`, `pending`, `review`, `materials/usage` | services.edit (+ on the job, or services.assign) |
| DELETE | `/services/:id/photos/:fileId`, `extras/:eid`, `discount-request` | services.edit |
| POST | `/services/:id/discount-decision` | services.assign |
| POST | `/services/:id/settle` | payments.create, or services.edit when on the job |
| POST | `/services/:id/workbill` | billing.create (and the billing feature) |
| GET | `/discount-requests` | services.assign |

### Materials and issues

| Method | Path | Permission |
|---|---|---|
| POST | `/services/:id/materials/request` | materials.use |
| POST | `/services/:id/materials` (issue), `materials/:mid/approve`, `materials/:mid/reject`, `materials/return` | materials.approve |
| PATCH | `/services/:id/materials/:mid` (price) | materials.approve or services.assign |
| DELETE | `/services/:id/materials/:mid` (withdraw a request) | materials.use or materials.approve |
| GET | `/mat-requests` | materials.approve |
| GET | `/svc-products` | materials.use or materials.approve |
| GET | `/mat-issues?status=open\|closed` | materials.use or materials.approve (own issues unless materials.approve) |
| POST | `/mat-issues/:id/reason` | materials.use or materials.approve |
| POST | `/mat-issues/:id/receive`, `/mat-issues/:id/decide` | materials.approve |

### Warranty

| Method | Path | Permission |
|---|---|---|
| GET | `/warranty/cases` (tabs: open, overdue, ready, closed, all, or a status; `sort`: updated, newest, oldest, caseNo; `q` also matches the vendor), `/warranty/cases/:id` | warranty.view (engineer/creator scope for "own" roles) |
| POST | `/warranty/cases` | warranty.create |
| PATCH | `/warranty/cases/:id` | warranty.edit |
| POST | `/warranty/cases/:id/status`, `/warranty/cases/:id/transport` | warranty.edit |
| PATCH, DELETE | `/warranty/cases/:id/transport/:tid` | warranty.edit |
| POST | `/warranty/cases/:id/notes`, `/warranty/cases/:id/photos`, `/warranty/cases/:id/voice` | warranty.view, plus being the case engineer or creator, or holding warranty.edit |
| DELETE | `/warranty/cases/:id/photos/:fileId`, `/warranty/cases/:id/voice/:fileId` | warranty.edit |
| POST | `/warranty/cases/:id/payments` | warranty.edit + payments.create |
| POST | `/warranty/cases/:id/convert` | warranty.edit + services.create |
| DELETE | `/warranty/cases/:id` | warranty.delete |
| GET | `/warranty/partners`, `/warranty/partners/:id` | warranty.view |
| POST | `/warranty/partners` | warranty.create |
| PATCH | `/warranty/partners/:id` | warranty.edit |
| GET | `/warranty/gstin/:gstin` | warranty.create or warranty.edit |
| POST | `/warranty/partners/:id/payments` | warranty.edit + payments.create |
| DELETE | `/warranty/partner-payments/:id` | warranty.edit + payments.delete |

### Settings, crew and collections

| Method | Path | Permission |
|---|---|---|
| GET | `/service-config` | services.view |
| PUT | `/service-config` | settings.manage |
| GET | `/crew/stats?month=YYYY-MM` | services.assign |
| GET | `/collections` | payments.view |
| POST | `/collections/confirm` | payments.create |

## Settings

Setting key `service.config`:
- `jobTypes`: offered for Jobs in the ticket form;
- `productIds`: the material picker shortlist;
- `overdueDays`.

Edited on `/services/settings` by `settings.manage` holders.

## Pages

| Route | Who sees it |
|---|---|
| `/jobs` (order 30) | Technicians in the menu; open to anyone with services.view |
| `/warranty`, `/warranty/:id` (order 200) | warranty.view |
| `/issues` (order 210) | materials.use or materials.approve |
| `/services/settings` | settings.manage |
| `/services/crew` | services.assign |
| Payments → Service collections tab | payments.view |

The ticket page (`/services/:id`) carries the workflow panels.

## Known limits

- `materials.approve` (store and issue decisions) is held only by Tenant Admin by default. Grant it to a store-keeper role as needed.
- Technicians' own role has no `payments.create`. They record on-site collections through `/settle` on their own jobs only.
- A field collection is not reversed automatically if accounts delete its payment. Lists ignore collections whose payment was deleted.
- Customer payments for warranty cases are customer-level payments, not tied to an invoice.
- The job report is shared through click-to-chat only. Template sending through the WhatsApp Cloud API belongs to the WhatsApp module.
- Seeded jobs have the same timestamps. Seeded "done today" and "collected today" figures reflect the moment the demo was seeded.
