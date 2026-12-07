# Development status

**Last updated:** 2026-12-07
**Phase:** 1–4 complete (foundation, identity & tenancy, core CRM, billing), with the frontend and the delivery pipeline. Next is phase 5.

## Test results (actually executed)

| Suite | Command | Result | When |
|---|---|---|---|
| Backend unit + API (Vitest + Supertest, in-memory Mongo replica set) | `cd backend && npm test` | **41 / 41 passed** (3 files) | 2026-12-07 |
| Backend lint (ESLint) | `cd backend && npm run lint` | **pass**, 0 problems | 2026-12-07 |
| Frontend type check (TypeScript 7 strict) | `cd frontend && npx tsc -b` | **pass** | 2026-12-07 |
| Frontend production build (Vite) | `cd frontend && npm run build` | **pass** | 2026-12-07 |
| End-to-end (Playwright, Chromium) | `cd frontend && E2E_PASSWORD=… npm run e2e` | **7 / 7 passed** | 2026-12-07 |
| Browser crawl: every page as admin, sales executive and technician; also the single-origin production build behind the strict CSP | `node e2e/crawl.mjs` | **0 console errors, 0 failed API calls** | 2026-12-07 |
| Frontend lint (oxlint) | `cd frontend && npm run lint` | **not run locally**: Windows Application Control blocks oxlint's native binary on this machine. It runs in CI on Linux | — |
| Docker image build | `docker build .` | **not run locally**: Docker is not installed on this machine. It runs in CI (`docker` job) | — |
| GitHub Actions | `.github/workflows/ci.yml` | **not run yet**: the repository has no remote | — |

### What the tests cover

- **Auth:**
  - Registration, login and lockout.
  - Refresh rotation and reuse detection, and the CSRF header.
  - Logout, logout-all.
  - Email verification, reset and invite flows.
  - Password rules, and messages that don't reveal whether an account exists.
- **Tenancy:**
  - Cross-tenant reads, updates and deletes are blocked; ids from another tenant return 404.
  - The tenant guard rejects unscoped queries.
  - Role scopes (all / team / own) are honoured.
  - The plan seat limit is enforced.
  - Disabled users and suspended tenants are refused.
- **Business rules:**
  - Paise and GST maths (CGST/SGST vs IGST, round-off), financial-year labels.
  - CSV round-trip with formula neutralisation.
  - Lead numbering, duplicates, stage history, lost reason, one-time conversion, import/export, field errors.
  - Ticket status flow and cancel reason.
  - Per-type, per-FY document numbers; approval → conversion; partial payments.
  - Dashboard and report figures match the database, with 12-month series.
  - Notes are serialised with an `id`.
  - Recurring to-dos.
- **E2E:**
  - Every module page renders for the admin.
  - Dashboard tiles match the API response.
  - Create a lead → it opens → add a note → find it in the list.
  - A deep link survives a reload.
  - A technician can't see or open leads or billing.
  - A sales executive only receives their own leads.
  - Signed-out visitors are redirected to login.

## Completed

See [docs/FEATURE_PARITY.md](docs/FEATURE_PARITY.md) for the item-by-item matrix.

- **Platform:**
  - Multi-tenant organizations with seven system roles plus custom roles and granular permissions.
  - Audit log, platform Companies console, real-time notifications, global search.
- **CRM:**
  - Leads (list and board, import/export, duplicates, assignment and round-robin, bulk actions, conversion).
  - Customers (360° view, merge).
  - Service desk (status flow, technician and helper, charges).
  - To-do list (recurrence, follow-ups).
  - Dashboard with every date preset.
  - Staff report.
- **Billing:** GST quotation, proforma, invoice, challan and credit note; approval and conversion; payments; products; printable documents.
- **Delivery:**
  - Dockerfile (single origin, health check), docker-compose with Mongo replica set and Redis.
  - GitHub Actions: lint, tests, build, e2e, Docker build. Render blueprint.
  - The SPA fallback means nested routes survive a refresh.
  - Strict CSP and secure cookies in production.

## Pending

Phases 5–10 in [docs/DEVELOPMENT_ROADMAP.md](docs/DEVELOPMENT_ROADMAP.md):
- Deals and multiple pipelines, calendar views.
- Communications: email, WhatsApp, SMS, calls.
- Server-side PDF, purchases, inventory and GST registers.
- BullMQ automation and the AI assistant.
- 2FA, custom fields, plan feature gating, PWA.
- Attendance, payroll, field visits, chat, projects, warranty.

## Known issues and limitations

1. **Concurrent refresh across tabs.** If two tabs refresh at the same moment with the same cookie, reuse detection treats the second request as token theft and signs both out. This is the safe failure. *Planned:* a short grace window for the immediately previous token.
2. **The reminder scheduler runs in-process.** It is correct for one instance. With several instances, use one worker until BullMQ lands in phase 8.
3. **PDF comes from the browser's print dialog** ("Print / PDF") with a print stylesheet. There is no server-side PDF or emailed invoice yet.
4. **Email is only sent when `SMTP_URL` is configured.** Otherwise the API reports `emailDelivered: false`. In development the links are written to the server log and browser console; they are never shown as sent.
5. **Main vendor chunk is about 640 kB minified (about 200 kB gzip).** Route pages and charts are lazy-loaded; further splitting is possible.
6. **Windows-only test quirk.** Run Vitest from a path with an upper-case drive letter (`E:\…`). Started from `e:\…`, Vitest loads itself twice and reports "failed to find the runner". CI on Linux is unaffected.
7. **Customer is a single entity.** A separate Company with many Contacts comes in phase 5.
