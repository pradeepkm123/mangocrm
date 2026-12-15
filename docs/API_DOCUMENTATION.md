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
| Branch | The Super Admin may send `X-Branch: <branchId>` to narrow lists to one branch (new records join it). It is ignored for everyone else: Admin staff and Sales admin always work in their home branch, other roles see what their scope allows |
| Scope | List and detail endpoints filter by the role's scope: `all`, `team` (own records plus direct reports') or `own` |
| Rate limit | 600 requests per minute per IP on `/api`; 30 requests per 15 minutes on the sign-in, registration and password endpoints |

## Endpoints

This table is a map. The OpenAPI spec at `/api/v1/openapi.json` is the complete, generated list.

| Group | Endpoints |
|---|---|
| Health | `GET /health` |
| Auth | `GET /auth/options` (public: is self sign-up open?) · `POST /auth/register` (403 `SIGNUP_CLOSED` unless the platform owner opened sign-up) · `login` · `refresh` · `logout` · `logout-all` · `verify-email` · `resend-verification` · `forgot-password` · `reset-password` · `accept-invite` · `change-password` · `GET /auth/me` · `sessions` · `login-history` (`?all=1` lists the whole team, needs `team.view`) |
| Me | `PATCH /users/me` |
| Dashboard & reports | `GET /dashboard?range=today\|yesterday\|week\|month\|quarter\|year\|custom&from&to` · `GET /reports?range` · `GET /reports/performance?range` |
| Search & notifications | `GET /search?q` · `GET /notifications` · `POST /notifications/read` · `POST /notifications/:id/read` |
| Leads | `GET /leads` (q, stage, priority, assigneeId, source, due, sort, page, view=board) · `GET /leads/stats` · `GET /leads/duplicates` · `GET /leads/export` · `POST /leads/import` (multipart CSV) · `POST /leads/bulk` · `POST /leads` · `GET\|PATCH\|DELETE /leads/:id` · `POST /leads/:id/stage` · `/notes` · `/convert` · `/customer` (find or create the lead's customer by phone/email without changing its stage; `leads.edit` + `customers.create`) |
| Customers | `GET /customers` · `/customers/pick` · `/customers/export` · `POST /customers` · `GET /customers/:id` · `/customers/:id/full` (360° view) · `PATCH\|DELETE /customers/:id` · `POST /customers/:id/merge` · `/notes` |
| Services | `GET /services` (tab, q, technicianId) · `/services/counts` · `/services/tabs` · `/services/technicians` · `POST /services` · `GET\|PATCH\|DELETE /services/:id` · `POST /services/:id/assign` · `/status` · `/notes` |
| Tasks | `GET /tasks?date&userId` · `GET /tasks/days?from&to` · `POST /tasks` · `PATCH\|DELETE /tasks/:id` |
| Products | `GET\|POST /products` · `PATCH\|DELETE /products/:id` |
| Billing | `GET /billing/docs` (type, status, customerId, leadId, q, page) · `/billing/counts` · `/billing/export` · `POST /billing/docs` · `GET\|PATCH\|DELETE /billing/docs/:id` · `POST /billing/docs/:id/status` · `/convert` |
| Payments | `GET /payments?from&to&mode&page` (returns `meta.byMode`) · `POST /payments` · `DELETE /payments/:id` |
| Team & roles | `GET /users/people` · `GET\|POST /users` · `PATCH\|DELETE /users/:id` · `POST /users/:id/reset-password` · `/resend-invite` · `GET\|POST /roles` · `PUT\|DELETE /roles/:id` |
| Settings & audit | `GET\|PATCH /settings/organization` · `GET /audit-logs?q&entity&page` |
| Files | `POST /files` (multipart) · `GET\|DELETE /files/:id` · `GET /files/:id/raw?exp&sig` (signed link, no session; answers byte ranges for players; full address when the API runs apart from the website) |
| Photos | `PUT\|DELETE /users/me/photo` · `PUT\|DELETE /users/:id/photo` (needs `team.edit`) |
| Push | Browsers: `GET /push/key` · `POST /push/subscribe` · `/push/unsubscribe`. Android app: `GET /push/native` (`{configured}`: `FCM_SERVICE_ACCOUNT` set) · `POST /push/native` (`{token, platform: "android", appVersion}`; returns `{registered: false, reason}` when not configured) · `POST /push/native/unregister` (own token only). Both: `POST /push/test` |
| Notes & reminders | `GET\|POST /notes` (day, q, user=me\|sent\|<userId>) · `GET\|PATCH\|DELETE /notes/:id` · `POST /reminders/parse` (text → title, date, time) |
| Birthday Automation (`birthdays.manage`: the Super Admin by default) | `GET /birthday-automation` (tiles, today's and upcoming birthdays, settings, channel readiness), `PUT /birthday-automation/settings`, `GET /birthday-automation/history?status=sent\|failed&channel=whatsapp\|email&q&page`, `POST /birthday-automation/history/:id/retry` |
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
