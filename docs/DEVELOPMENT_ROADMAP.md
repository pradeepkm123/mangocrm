# Development roadmap

The phases follow the master specification. A phase is closed only when its automated tests pass and it has been checked in a real browser, and each closed phase gets a git checkpoint. See [DEVELOPMENT_STATUS.md](../DEVELOPMENT_STATUS.md) for the current state.

| Phase | Scope | State |
|---|---|---|
| 1. Foundation | Repo layout, env config, Mongo connection, logging, error envelope, OpenAPI, security middleware | ✅ |
| 2. Identity & tenancy | Org registration, JWT access + rotating refresh, email verification, reset, invites, lockout, sessions; tenant guard; roles & permissions with scopes; audit log; platform super admin | ✅ |
| 3. Core CRM | Leads (list, board, import/export, duplicates, assignment, conversion), customers (360° view, merge), service desk, to-dos, dashboard with real aggregations, global search, notifications | ✅ |
| 4. Billing | Products; GST quotations, proforma, invoices, challans, credit notes; approval & conversion; payments; printable documents | ✅ (server-side PDF moved to phase 7) |
| — Frontend & delivery | Pages for phases 1–4, design system, dark mode, mobile nav; Docker, compose, CI, Render blueprint; Playwright e2e | ✅ |
| 5. Sales depth | Deals as a separate entity with multiple pipelines and custom stages; companies ↔ multiple contacts; calendar week/month views; lead scoring rules | ⏳ next |
| 6. Communications | Provider-agnostic email (SMTP / API), WhatsApp Cloud API, SMS, click-to-call logging; templates; bulk sends with per-recipient status; inbound webhooks; calls/messages dashboard charts. Each channel is disabled until its provider is configured and **never reports a fake success** | ⏳ |
| 7. Accounts | Server-side PDF (Classic / Modern / Thermal), email invoice; purchases, expenses, vendors; inventory & stock with low-stock alerts; branches; GST sales/purchase summaries, HSN summary, sales & purchase registers, P&L | ⏳ |
| 8. Automation & AI | Redis + BullMQ job queue (replacing the in-process scheduler); workflow rules (trigger → conditions → actions); AI assistant through Ollama or OpenAI in English, Tamil and Hindi, calling the same permission-checked services as the API, so it **can never see or change what the user can't** | ✅ Mango, the AI gateway, approvals, 11 workflow rules, and a MongoDB event outbox with job leases in place of a Redis queue (enough for one server; see [SCALING.md](SCALING.md)). What was built: [MANGOFLO_INTELLIGENCE_PLAN.md](MANGOFLO_INTELLIGENCE_PLAN.md) |
| 9. Platform polish | 2FA (TOTP), custom fields & form builder on the existing `custom` maps, plan-based feature gating, PWA install & offline shell, i18n of the UI | ⏳ |
| 10. Reference HR & field modules | Attendance (check-in/out, leave & permission requests, holidays), payroll (PF/ESI/PT/TDS), field visits, internal chat, projects, warranty & AMC, issues | ⏳ (behaviour designed from requirements; the reference screens were not observable) |
| 11. Partner network | Vendor, distributor and dealer portals; linked invoices between partners; stock by location; serial numbers; credit terms for every relationship; warranty policies with a dealer grace period; dealer warranty claims into the existing Warranty & Service desk | 🟡 all 8 phases built, committed and live, and their automated tests pass; not yet checked in a real browser ([PARTNER_NETWORK_PLAN.md](PARTNER_NETWORK_PLAN.md), sections 11 and 12): vendor, distributor and dealer portals; credit days and limits for vendors and for each dealer link, spread payments, the overdue block; stock sent with linked invoice and purchase; dealer and retail sales; returns; the serial register beside the inventory software's (read only); warranty rules with grace (Option A, 2 years) and the 6-hourly start job; dealer claims into the Warranty & Service desk; 4 partner rules; isolation tests and a local load test. All four decisions taken |

## Architecture notes for upcoming phases

- **Queue:** events are kept in MongoDB (`jobs/events.js`, an outbox with retries) and background jobs hold a lease (`jobs/lease.js`), so nothing runs twice with several servers. `REDIS_URL` is in the env schema for when a second server needs the socket.io Redis adapter and a shared rate-limit store ([SCALING.md](SCALING.md)).
- **Communication providers:** each channel will be an adapter with `isConfigured()` and `send()` returning `{ delivered, providerId?, error? }`. The UI will show "not configured" states rather than disabled-looking fake buttons.
- **AI:** tools exposed to the model will be thin wrappers over the existing service functions with the caller's `ctx`, so tenant isolation and scope checks apply unchanged.
