# API

- **Base path:** `/api/v1`
- **Live server:** `https://mangocrmbackend.onrender.com`, so the full base is `https://mangocrmbackend.onrender.com/api/v1`. The examples below use a local server (`http://localhost:4000`); swap in the live address to call it.
- **Machine-readable spec:** OpenAPI 3.1 at **`/api/v1/openapi.json`**. Swagger UI is at **`/api/docs`**.
- **Postman:** import [docs/postman/MangoFlo.postman_collection.json](postman/MangoFlo.postman_collection.json). Set `email` and `password`, send **Auth › POST /auth/login** (it stores the token every other request sends), and change `baseUrl` for a local server. After a route changes, run `npm run postman` in `backend/` to rebuild it.

The spec is generated from the router itself: request bodies come from the Zod validators, the required permissions come from the `requirePerm` middleware, and Super Admin routes are marked from `requireSuperAdmin`. This means it cannot drift from the code.

## Conventions

| | |
|---|---|
| Auth | `Authorization: Bearer <accessToken>`. Access tokens last 15 minutes |
| Refresh | `POST /auth/refresh` with the HttpOnly `rt` cookie (path `/api/v1/auth`) **and** the header `X-Requested-With: crm` (CSRF guard). Returns a new access token and rotates the cookie. Reusing an old refresh token revokes the whole session family |
| Success envelope | `{ "data": ... }`. Lists return `{ "data": [...], "meta": { "page", "limit", "total", "pages" } }` |
| Error envelope | `{ "error": { "code", "message", "details?" } }`. 422 `VALIDATION_ERROR` includes `details.fieldErrors`; 409 `DUPLICATE` includes the duplicates; 401, 403, 404 |
| Money | Request bodies take **rupees** (decimals allowed). Responses return **paise** (integers) |
| Tenancy | The tenant always comes from the token. Any `tenantId` in a body or query is ignored |
| Branch | The Super Admin may send `X-Branch: <branchId>` to narrow lists to one branch (new records join it). It is ignored for everyone else: Admin staff and Sales admin always work in their home branch, other roles see what their scope allows. See [Branch view](#branch-view) for what follows the branch |
| Scope | List and detail endpoints filter by the role's scope: `all`, `team` (own records plus direct reports') or `own` |
| Rate limit | 600 requests per minute per IP on `/api`; 30 requests per 15 minutes on the sign-in, registration and password endpoints |

## Branch view

When the Super Admin sends `X-Branch` (the topbar switcher), the answer holds that branch's data only. Records and people with no branch show under All branches (no header) only. Admin staff and Sales admin, who are held to their home branch, see their branch plus the records with no branch, as before.

| Follows the branch | How |
|---|---|
| Leads, customers, service tickets, quotations and invoices, projects, warranty cases, credit approvals | The record's own branch |
| Payments (`/payments`, `/billing/timeline`, dashboard revenue, billing overview and reports) | The invoice's branch; with no invoice, the ticket's; with neither, the customer's |
| To-dos (`/tasks`, `/tasks/days`, the dashboard count, `/guide/today`) | Assigned to one of the branch's people, or linked to one of its leads, customers or tickets |
| People lists: payroll employees, advances, leave (team), attendance calendar, staff report, performance, birthdays, field staff and plans, calls and call devices, lead lists, crew, material issues | The person's home branch |

Not branch-tagged, so shown in full under All branches: purchases, expenses, vendors, stock, cash and bank accounts and their entries (`/billing/timeline` lists customer payments only and returns `meta.branchOnly` with the kinds it left out), settings, chat, WhatsApp, mail, notes, notifications, roles and the audit log. Holidays show the branch's plus the company-wide ones. Pickers (`/users/people`, `/services/technicians`) and personal pages (your own leave and attendance) are not narrowed. A record opened by id is never narrowed.

`GET /branches` names each branch's Admin staff: `admin: { id, name, title }` (the earliest added if there are several), or `null`. When the Super Admin picks a branch, the To-do page opens on that person's list (`/tasks?userId=<admin id>`), greets them, and offers only the branch's people and "Everyone in" that branch. With no Admin staff, it opens on the branch's whole list.

`/guide/today` under a branch lists that branch's share of the person's work. Items it leaves out stay open in the saved day plan; they are settled the next time the full list is read.

## HR, Finance and leave approvals

Two built-in roles work across every branch (scope `all`). Only the Super Admin gives, changes or resets them, as with the branch admins. The same holds for a company's own role that works like HR or Finance (`worksLike: 'hr' | 'finance'`, see `isAdminRole` in `config/permissions.js`). `PATCH /users/:id` with such a role answers 403 for anyone but the Super Admin, and Team → Branches (`GET /users/hierarchy`) lists those people with the admins. Member responses carry the role's `worksLike`.

| Role | Gets |
|---|---|
| HR (`hr`) | Team (view, edit staff), attendance (team view and corrections), leave approvals, holidays, payroll, salary advances, Birthday Automation, to-dos, chat, mail |
| Finance (`finance`) | Customers (view, export), billing (no delete), payments (no delete), purchases, vendors, expenses, cash & bank, reports, stock and products (view), payroll and advances, to-dos, chat, mail. The dashboard also shows cash & bank, what customers owe, what is owed to vendors and this month's expenses (`GET /billing/overview`) |

Leave, permission, week-off and attendance requests are decided by **HR and the Super Admin only**. `leave.approve` is held only by the Super Admin, the HR role and a company's own roles that work like HR; it is dropped from any other role or personal grant (`ROLE_ONLY` in `config/permissions.js`), and the Roles & features catalog marks it `only: ["hr"]`. Admin staff and Sales admin see their branch's requests (`GET /leave?scope=team`, with `attendance.view_team`) and get `canDecide: false`; `POST /leave/:id/decide` answers 403 for them. Only the Super Admin decides their own request, so HR's own leave goes to the Super Admin. Upgrading a company to permission version 9 creates the two roles and removes `leave.approve` from every other role and personal grant.

HR and the Super Admin (`holidays.manage`) can make the last Saturday of every month an office holiday with `POST /holidays/last-saturdays {year, name?, branchId?}`: days from today on are added as ordinary holidays (each one can be renamed, moved or deleted), days already off are skipped, and copying the year puts them on the next year's last Saturdays.

Every `POST /attendance/check-in` and `POST /attendance/check-out` needs `lat` and `lng` (and takes `accuracy`). Without them the answer is 400 `LOCATION_REQUIRED` and no punch is saved. The location is stored on the punch, and the attendance register shows it with a map link.

A punch outside the office radius follows the `geofence` setting. `flag` ("Allow and flag", the default and the demo's setting) saves it at once with `outside: true`, with no approval. It also sends an `attendance.outside` notification ("<name> checked in outside the office", "3.3 km from Head office at 8:07 pm", linking to `/attendance?tab=overview`) to everyone with `leave.approve`: HR, the Super Admin and roles that work like HR. The person who punched is never notified. `request` ("Ask for approval") and `block` answer 400 `OUTSIDE_OFFICE`; with `request`, `details.request` is true and the app opens the check in / out request. Punches inside the radius send no notification.

`POST /attendance/requests` (a check in / out request for approval) takes `where`: `office`, `home`, `customer` or `other`. With `office` or `home` no customer or place is needed. The place is saved as the office's name (the one sent in `place` if it names an office, else the nearest) or as "Home (work from home)". `customer` needs `customerId` (with `customers.view`) or a typed `place`, and `other` needs `place`. `customerId` is accepted only with `customer` (422 otherwise). Requests without `where`, from older apps, work as before. `reason` is optional on this request (`LeaveRequest.reason` stays required for leave, permission and week-off), and the approver's notification leaves it out when it is empty. The request's `site.where` and `GET /attendance/today` → `siteRequests[].where` return it.

## Endpoints

This table is a map. The OpenAPI spec at `/api/v1/openapi.json` is the complete, generated list.

| Group | Endpoints |
|---|---|
| Health | `GET /health` |
| Auth | `GET /auth/options` (public: is self sign-up open?) · `POST /auth/register` (403 `SIGNUP_CLOSED` unless the platform owner opened sign-up) · `login` · `refresh` · `logout` · `logout-all` · `verify-email` · `resend-verification` · `forgot-password` · `reset-password` · `accept-invite` · `change-password` · `GET /auth/me` · `sessions` · `login-history` (`?all=1` lists the whole team, needs `team.view`) |
| Me | `PATCH /users/me` |
| Dashboard & reports | `GET /dashboard?range=today\|yesterday\|week\|month\|quarter\|year\|custom&from&to` · `GET /reports?range` · `GET /reports/performance?range` |
| Search & notifications | `GET /search?q` · `GET /notifications` · `POST /notifications/read` · `POST /notifications/:id/read` |
| Leads | `GET /leads` (q, stage, priority, assigneeId, source, due = today / overdue / due (both: the "Follow-ups due" tab), sort, page, view=board) · `GET /leads/stats` (stage counts and follow-ups due, for the branch in `X-Branch`) · `GET /leads/duplicates` · `GET /leads/export` · `POST /leads/import` (multipart CSV) · `POST /leads/bulk` · `POST /leads` · `GET\|PATCH\|DELETE /leads/:id` · `POST /leads/:id/stage` · `/notes` · `/convert` · `/customer` (find or create the lead's customer by phone/email without changing its stage; `leads.edit` + `customers.create`) |
| Customers | `GET /customers` · `/customers/pick` · `/customers/export` · `POST /customers` · `GET /customers/:id` · `/customers/:id/full` (360° view) · `PATCH\|DELETE /customers/:id` · `POST /customers/:id/merge` · `/notes` |
| Services | `GET /services` (tab, q, technicianId) · `/services/counts` · `/services/tabs` · `/services/technicians` · `POST /services` · `GET\|PATCH\|DELETE /services/:id` · `POST /services/:id/assign` · `/status` · `/notes` |
| Tasks | `GET /tasks?date&userId` · `GET /tasks/days?from&to` · `POST /tasks` · `PATCH\|DELETE /tasks/:id` |
| Products | `GET\|POST /products` · `PATCH\|DELETE /products/:id` |
| Billing | `GET /billing/docs` (type, status, customerId, leadId, q, page) · `/billing/counts` (per type, for the branch in `X-Branch`: n = every document; total and paid = issued ones, no drafts or cancelled; invoices also net = less issued credit notes, and due = still to be received) · `/billing/export` · `POST /billing/docs` · `GET\|PATCH\|DELETE /billing/docs/:id` · `POST /billing/docs/:id/status` · `/convert` |
| Payments | `GET /payments?from&to&mode&page` (returns `meta.byMode`) · `POST /payments` · `DELETE /payments/:id` |
| Team & roles | `GET /users/people` · `GET\|POST /users` · `PATCH\|DELETE /users/:id` · `POST /users/:id/reset-password` · `/resend-invite` · `GET\|POST /roles` · `PUT\|DELETE /roles/:id` |
| Settings & audit | `GET\|PATCH /settings/organization` · `GET /audit-logs?q&entity&page` |
| Files | `POST /files` (multipart) · `GET\|DELETE /files/:id` · `GET /files/:id/raw?exp&sig` (signed link, no session; answers byte ranges for players; full address when the API runs apart from the website) |
| Photos | `PUT\|DELETE /users/me/photo` · `PUT\|DELETE /users/:id/photo` (needs `team.edit`) |
| Push | Browsers: `GET /push/key` · `POST /push/subscribe` · `/push/unsubscribe`. Android app: `GET /push/native` (`{configured}`: `FCM_SERVICE_ACCOUNT` set) · `POST /push/native` (`{token, platform: "android", appVersion}`; returns `{registered: false, reason}` when not configured) · `POST /push/native/unregister` (own token only). Both: `POST /push/test` |
| Notes & reminders | `GET\|POST /notes` (day, q, user=me\|sent\|<userId>) · `GET\|PATCH\|DELETE /notes/:id` · `POST /reminders/parse` (text → title, date, time) |
| Birthday Automation (`birthdays.manage`: the Super Admin by default) | `GET /birthday-automation` (tiles, today's and upcoming birthdays, settings, channel readiness), `PUT /birthday-automation/settings`, `GET /birthday-automation/history?status=sent\|failed&channel=whatsapp\|email&q&page`, `POST /birthday-automation/history/:id/retry` |
| Price List (`price_list.view`: every role by default; `price_list.manage`: the Super Admin only, no role or personal grant can carry it) | `GET /price-list` (the current price list: `{id, name, mime, size, updatedAt, updatedBy}`, or `null`) · `GET /price-list/file` (the file itself with its own `Content-Type`; PDFs and pictures `inline`, other types `attachment`; `Cache-Control: no-store`, `Content-Security-Policy: sandbox`; 404 when none) · `PUT /price-list` (`{fileId}`: a file the Super Admin uploaded with `POST /files`, purpose `price_list`. Taken: PDF, Excel `.xlsx`, CSV, Word `.docx`, JPG, PNG, WebP and plain text, and the contents must match the type: a PDF starts with `%PDF-`, an `.xlsx`/`.docx` is a zip with a workbook/document part, a picture has its signature, CSV and text have no zero bytes. Anything else is a 400 that says what to upload. The old one is marked deleted) · `DELETE /price-list` (takes it down). Changes are in the audit log (`price_list.create`, `.update`, `.delete`) and send `changed { entity: "pricelist" }` |
| Job Vacancies (`vacancies.view`: every role by default; `vacancies.manage`: HR and the Super Admin only, no other role or personal grant can carry it) | `GET /vacancies?state=open\|on_hold\|closed` (newest first; `{today, manage, items, counts?}`; each item has `state` (an open job past its last day to apply is `closed`), `daysLeft` and `branch`; people who only view always get the open ones, without counts or who posted them) · `GET /vacancies/:id` (404 for them when it is not open) · `POST /vacancies` (`{title, department?, branchId?, type: full_time\|part_time\|contract\|internship, openings, experience?, salary?, skills?, description, howToApply?, closesOn?, status?: open\|on_hold\|closed}`; 201) · `PATCH /vacancies/:id` (the whole vacancy; optional fields left out are cleared) · `DELETE /vacancies/:id` (204; marked deleted). 400 when an open job's last day has passed or the branch is not the company's. The topbar branch switcher narrows the list to that branch and the any-branch jobs. Changes are in the audit log (`vacancies.create`, `.update`, `.delete`) and send `changed { entity: "vacancies" }` |
| Inventory: the company's inventory software, read from its MongoDB database and never changed (`warehouse.view`: the Super Admin by default, can be given in Roles & features; `warehouse.manage`: the Super Admin only, no role or personal grant can carry it). Not the Billing Desk's own stock (`/billing/inventory`) | `GET /warehouse/connection` (`warehouse.view` or `warranty.view`: `{connected}`; with `warehouse.view` also `demo, server, host, database, user, savedAt, savedBy`, never the address. `server: true` when the company saved no address and reads the server's `INVENTORY_MONGO_URI`, which `INVENTORY_COMPANY` can keep to named companies; an address the company saves comes first) · `PUT /warehouse/connection` (`warehouse.manage`; `{uri}`: a `mongodb+srv://` or `mongodb://` address ending with the database name. It is checked: it must answer within 10 s and hold the `products` and `warehouses` lists, else a 400 that says what to fix (`INVENTORY_ADDRESS`, `INVENTORY_UNREACHABLE`, `INVENTORY_NOT_FOUND`, `INVENTORY_UNREADABLE`). Saved encrypted; returns the status and `counts`) · `DELETE /warehouse/connection` (204) · `GET /warehouse/stock?account=all\|<id>` (`accounts` and `view`: for `all`, product groups by sub-category with `stock` and `products`; for a warehouse account, `received`, `sold` and `balance` per group from its store receipts and sales. `general: true` marks groups named CAMERA, OTHER, NONE and the like) · `GET /warehouse/products?q&category&state=in\|low\|out&page&limit` (category tiles with in / low / out counts, `all`, and product cards; prices in paise) · `GET /warehouse/dispatches?q&customer&salesPerson&from&to&sort=newest\|oldest\|value\|units&page&limit` (`totals {invoices, value, units, customers}` for the filter, the customer and sales-person choices, and invoice lines with their barcodes. A line with no quantity counts its price once) · `GET /warehouse/dispatches/export` (CSV, same filters, up to 20,000 lines) · `GET /warehouse/reports/inward\|outward\|sales?from&to&brand&category&page&limit` (inward entries, dispatches, or what warehouse accounts sold on; `totals {entries, quantity, value, left}`: entries with a quantity over 10 lakh are left out of quantity and value and listed in `odd`) · `GET /warehouse/reports/:kind/export` (CSV) · `GET /warehouse/warranty?code` (`warehouse.view` or `warranty.view`; a serial number or barcode, or a QR code's text, of which the part before the first comma is used. `{found: false}`, or the product, `warranty {state: active\|expired\|replaced\|not_started\|unknown, months, start, end, from: record\|sale\|dispatch, daysLeft}`, the customer, dispatch, store sale and a history of inward, dispatch, store, sale, replacement, service and RMA events. Phone numbers, addresses and prices only with `warehouse.view`). Connecting and disconnecting are in the audit log (`warehouse.connect`, `warehouse.disconnect`) |
| Champions (`champions.view`: the Super Admin and Admin staff by default) | `GET /champions?period=yesterday\|month\|last_month` (the leaderboard; people of the viewed branch, an Admin staff's own branch) |
| Data controls | `POST /account/delete` (password; erases your details, keeps work records; refused for the last Tenant Admin) · `GET\|POST /data/wipe` (Tenant Admin; categories with counts; `what[]`, password, `confirm: "DELETE"`) · `POST /data/delete-organization` (Tenant Admin; password, `confirm` = organization name; logins stop, purge after 30 days) |
| Backup (`settings.manage`) | `GET /backup/status` (last backup, month-end `due`, tables) · `GET /backup/download?files=0\|1` (ZIP: `backup.xlsx`, `data/<table>.json` in Extended JSON, `organization.json`, optional `files/`; no passwords, sessions or secrets; 429 `BACKUP_RUNNING` if one is in progress) |
| Plan & subscription (`settings.manage`; 404 while the platform owner has plans & billing off, the default) | `GET /subscription` (entitlement, prices, invoices, open request) · `POST /subscription/order` (Razorpay order; 409 `PAYMENTS_NOT_CONFIGURED` without keys) · `POST /subscription/verify` (checkout signature) · `POST /subscription/request` · `DELETE /subscription/request/:id` · `GET /subscription/invoices/:id` · `POST /subscription/webhook` (Razorpay, no session, `X-Razorpay-Signature`) |
| AI calls (only with `AI_CALLS_ENABLED=true`, off by default: then every route below answers 404; `ai_calls.manage`: the Super Admin by default; plan feature `leads`; see [modules/ai-calls.md](modules/ai-calls.md)) | `GET\|PUT /ai-calls/settings` · `POST /ai-calls/settings/new-link` · `POST /ai-calls/test-call` · `POST /ai-calls/preview` (CSV text → rows with the CRM record and details each matches) · `GET\|POST /ai-calls/campaigns` (create needs `consent: true`) · `GET\|DELETE /ai-calls/campaigns/:id` · `GET /ai-calls/campaigns/:id/calls` · `POST /ai-calls/campaigns/:id/start` (400 listing what is missing until Bolna is connected) · `/pause` · `/cancel` · `GET /ai-calls/calls/:id` · `POST /ai-calls/calls/:id/retry` · `/skip` · `GET\|POST /ai-calls/do-not-call` · `DELETE /ai-calls/do-not-call/:id` · `POST /ai-calls/hook/:token` (Bolna call reports, no session; the record is read back from Bolna) |
| MangoFlo Guide (no permission of its own; each item comes from a source the person can open; see [modules/guide.md](modules/guide.md)) | `GET /guide/today` · `GET /guide/day?date` · `POST /guide/snooze` · `/dismiss` · `/restore` · `GET\|PATCH /guide/prefs` · `GET /guide/walkthroughs` · `PUT /guide/walkthroughs/:id` · `GET /guide/ai` · `POST /guide/ask` (503 `AI_DISABLED` without `AI_PROVIDER`) |
| Platform (super admin) | `GET /platform/tenants?q&page` (with `entitlement` per company and `totals`) · `PATCH /platform/tenants/:id` (status, plan) · `PUT /platform/tenants/:id/plan` (plan, modules, seats, until; records no payment) · `GET /platform/tenants/:id/payments` · `GET\|PUT /platform/plan-config` (`selfSignup`, `plans` — plans & billing on/off, prices, trial days, free users, seller, invoice prefix) · `GET /platform/renewals?status` · `POST /platform/renewals/:id/approve` (amount, reference) · `/reject` · `GET /platform/invoices/:id` · `POST /platform/tenants` (new company: name, ownerName, email, phone, password) · `POST /platform/tenants/:id/restore` · `POST /platform/tenants/:id/purge` (`confirm` = name) |

## Real-time (Socket.IO, path `/socket.io`)

The client authenticates with `auth: { token }`. The server joins it to the rooms `t:<tenantId>` and `u:<userId>`.

| Event | Payload | Sent when |
|---|---|---|
| `notification` | Notification document | A lead or ticket is assigned to you, a to-do reminder fires, and similar |
| `changed` | `{ entity }` (lead, customer, service, task, billing) | Records of that type changed in your tenant. The client invalidates its cached queries and refetches through the normal, permission-checked API, so no record data travels over the socket |

## Example

```bash
# Sign in (keep the cookie for refresh)
curl -c jar -H 'Content-Type: application/json' \
  -d '{"email":"admin@demo.local","password":"<DEMO_PASSWORD>"}' \
  http://localhost:4000/api/v1/auth/login
# → { "data": { "accessToken": "...", "user": {...} } }

curl -H "Authorization: Bearer $TOKEN" 'http://localhost:4000/api/v1/leads?stage=Quotation&page=1'
```
