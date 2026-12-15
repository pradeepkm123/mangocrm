# Feature parity matrix

The matrix compares the reference ([REFERENCE_AUDIT.md](REFERENCE_AUDIT.md)) and the master specification with what is implemented in this repository.

**Legend:**
- ✅ **done:** implemented, and covered by an automated test or verified in the browser.
- 🟡 **partial:** some of the feature works; the gap is stated.
- ⏳ **planned:** not started; the phase is in [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md).
- ⛔ **not verified in reference:** the reference screen was not observable.

| Area | Reference / spec | Status | Notes |
|---|---|---|---|
| **Platform** | | | |
| Organization sign-up, login, logout | ✓ | ✅ | Registration runs in a transaction; the org admin gets the Tenant Admin role. Self sign-up is a platform owner's switch, off by default: companies are then added by the owner, and only each company's Super Admin creates user accounts |
| Access + refresh tokens, rotation, reuse detection | spec | ✅ | Refresh token is an HttpOnly cookie scoped to `/api/v1/auth`. If a rotated token is reused, the whole session family is revoked |
| Email verification, forgot/reset password, invitations | spec | ✅ | Real email only when `SMTP_URL` is set. Otherwise it reports `emailDelivered:false` and never pretends to send |
| Account lockout, login history, active sessions, sign out everywhere | spec | ✅ | Locks after 5 failed attempts |
| 2FA | spec | ⏳ | Phase 9 |
| Multi-tenant isolation | spec | ✅ | `tenantId` comes from the session. A Mongoose guard rejects unscoped or foreign-tenant queries. Tests cover cross-tenant reads and writes |
| Roles: Super Admin, Admin staff, Sales admin, Sales staff, Technician staff, Support staff, Custom | spec + ref | ✅ | The Super Admin plus five built-in roles (the old Sales Manager, Team Leader, Support Executive and Read-only roles were retired: an upgrade deletes them where unused and keeps them as the company's own role where people have them). Anything else is added in Roles & features. Record visibility: all / branch / team / own. **Champions** (`champions.view`): the Super Admin and Admin staff by default, an Admin staff seeing their branch's people. **Branch switcher**: the Super Admin only; the API ignores `X-Branch` from anyone else |
| Granular permissions, enforced by the backend | spec | ✅ | 13 modules × actions. UI gates mirror the API, but the API is the authority |
| Platform super admin: Companies | ref `owner` | ✅ | Totals (companies, active users, paid companies); per-company usage, plan and period; suspend/reactivate; set plan, modules, users and last day; renewal requests (record payment or decline); payment history and invoices. No access to tenant business data |
| Plans, trial and seat limits | ref plan gating, `renewOpen` | ✅ | New sign-ups get a trial (length set by the owner). When a trial or paid period ends, only the free plan stays on (attendance for a few users); data is kept. Menus and APIs follow the plan (402 `PLAN_UPGRADE_REQUIRED`); user seats are enforced. **Plans & billing is a platform owner switch (Companies → Sign-up & plans), off by default** while the CRM runs one company: every company has the whole CRM for any number of users, nothing ends, no expiry reminders (`entitlement.kind` = `unlimited`) |
| Plan & billing page, renewal | ref Profile → Plan | ✅ | Modules on, period, prices, invoices. Choose whole CRM or modules, users and months, with GST bill details. Pays through Razorpay Checkout when `RAZORPAY_KEY_ID`/`SECRET` are set (signature checked, payment fetched and captured, webhook as backup); otherwise sends a renewal request to the owner, with WhatsApp/email links if the owner set contacts. Trial strip, ended strip, "ends in N days" reminder in the app and as notifications. Hidden while plans & billing are off: no menu entry, page (`/plan` goes home; the API answers 404), trial strip, dashboard plan card or Settings plan link; the owner's Companies list drops its plan column, paid count and renewal requests |
| Delete my account | ref Profile → Delete my account | ✅ | Password required. Name, phone, email and photo are erased (the photo's bytes too); work records stay. The last Tenant Admin is refused. Admins are told, including about open jobs |
| Delete old data | ref Profile → Delete old data | ✅ | Tenant Admin, password and DELETE. Categories with live counts; modules add their own (`wipe` in the module object). Linked files are removed. Tenant Admin logins always stay |
| Delete the organization | ref Profile → Delete my account (Super Admin) | ✅ | Tenant Admin, password and the organization's name. All logins stop at once; the data is purged after 30 days (daily job) unless the platform owner restores it or deletes it for good sooner |
| Owner: new company | ref `ownerNew` | ✅ | Creates the organization, system roles and its Tenant Admin login, on the trial |
| Organization backup | ref Profile → Backup | ✅ | One ZIP: Excel workbook (a sheet per table), exact JSON copy for restoring, organization settings, and optionally every uploaded file. Credentials are never included. Last backup shown; month-end reminder from the 25th to the 5th |
| Subscription GST invoices | ref `/api/pay/invoice` | ✅ | Numbered per financial year (`SUB/2026-27/0001`); CGST+SGST or IGST from the GSTIN state codes; printable |
| Audit log | spec | ✅ | Create/update/delete/export/permission changes, filterable |
| **Navigation & UX** | | | |
| Sidebar in reference order, collapsible | ref | ✅ | |
| Jump to… ⌘K global search | ref | ✅ | Leads, customers, tickets and documents, scoped by permission |
| Notifications bell (real-time) | ref | ✅ | Socket.IO rooms per tenant and user |
| + Quick create | ref | ✅ | Lead, customer, ticket, to-do, quotation |
| Mobile bottom nav | ref | ✅ | |
| Dark mode | spec | ✅ | Its own token set, not an automatic inversion |
| PWA install, web push | ref | ✅ | Installable app, service worker, push notifications to each device when VAPID keys are set. Android app: [android-app.md](modules/android-app.md) (notifications through Firebase when `FCM_SERVICE_ACCOUNT` is set) |
| **Dashboard** | | | |
| Real aggregations, permission-gated sections | spec | ✅ | Every number comes from MongoDB aggregations. The e2e test checks the UI against the API |
| Date presets: Today / Yesterday / Week / Month / Quarter / Year / Custom | spec + ref | ✅ | IST boundaries |
| Collections trend, pipeline by stage, sources, tickets by type, technician workload, team performance, activity | ref charts | ✅ | |
| Calls / messages per day, campaign result | ref | 🟡 | The data and APIs exist (`/calls/report`, WhatsApp messages, `/whatsapp/campaigns`); the dashboard charts are not added yet |
| **To-do list** | ref | ✅ | Date strip, day view, overdue, recurrence, assign to others, lead follow-ups due. **New task** dialog with time chips (9 AM … Tomorrow 10 AM) and "For" (others only with `tasks.assign`) |
| **Notes, voice messages** | ref | ✅ | Phone-style notes editor (pin, Done, Today/Me chips, checklist, autosave, reminder time). Voice message: record up to 5 minutes, schedule it for yourself or (with `tasks.assign`) someone else; delivered as an in-app notification with playback |
| **Google Calendar, Siri, Google Assistant** | ref Profile | ✅ | Per-person secret ICS feed of to-dos, reminders and follow-ups; Siri Shortcuts hook `/api/v1/hook/<token>/remind?text=` (token hashed, rate-limited, parsed by the reminder parser); "Say a reminder" PWA shortcut (`/?say=1`); Reset my links. Google needs the API on a public URL to fetch the feed |
| **Leads** | | | |
| List with stat tabs, filters, column chooser, pagination | ref | ✅ | |
| Kanban board with drag-and-drop | spec | ✅ | Optimistic move with rollback; asks for a lost reason |
| Lead side panel (quick view) | ref | ✅ | Opens from the list and board (full screen on phones), "Open full page" link. Stage chips, follow-up card (overdue / today / upcoming, who it is for, Change with quick dates and a note), notes and calls, team discussion with participants, the lead's WhatsApp chat (or an honest "not set up" note), field visits with "Assign field visit", quotations and invoices with "New quotation" (makes the customer without changing the stage), Edit, Convert to project, Won · create new job, Archive. The full lead page uses the same sections |
| Stage history, notes, follow-up date, priority, score, value | ref | ✅ | |
| Duplicate detection (phone/email) | spec | ✅ | 409 with matches; "create anyway" option |
| Assignment, round-robin auto-assign, bulk assign/stage/delete | spec | ✅ | |
| CSV import (validation, duplicate skip) / export | spec | ✅ | Formula injection neutralised |
| Convert to customer (once) | spec | ✅ | Transaction |
| Call leads, calling lists, bulk WhatsApp campaigns | ref | ✅ | [calls.md](modules/calls.md), [communications.md](modules/communications.md). Automatic call capture through the MangoFlo Android app ([android-app.md](modules/android-app.md)); manual logging works without it |
| **Customers** | | | |
| Directory, 360° view (tickets, billing, payments, leads, to-dos, notes, timeline) | spec + ref | ✅ | |
| Merge duplicates | spec | ✅ | Transaction; moves every related record |
| Separate Companies / Contacts entities | spec | 🟡 | A customer has a `company` field. A separate company entity with multiple contacts is Phase 5 |
| **Service desk** | | | |
| Tickets/jobs with status tabs, allowed-transition flow | ref | ✅ | New → Assigned → In Progress → Work Pending → Awaiting Payment → Resolved, or Cancelled with a reason |
| Technician + helper assignment, workload | ref | ✅ | |
| Charges, discount, payment against ticket | ref | ✅ | |
| Technician "My Jobs" / job workflow | ref | ✅ | [serviceops.md](modules/serviceops.md): My Jobs, start with GPS, photos, materials, extras, discount requests, signature, on-site collection, work bill. Technician dashboard tiles on the main Dashboard are not added yet (`/tech/dashboard` exists) |
| Warranty & Service, Issues | ref | ✅ | Warranty cases with partners, transport and payments. **Issues** page Open/Closed: received back (full or partial), salary cut (a real payroll advance linked to the ticket), approved without a cut; a ticket can't be resolved while an issue is open |
| Job detail parity | ref | ✅ | Ticket chat, WhatsApp section (honest when not connected), earlier allocations, re-allocate with cross-branch ⚠ and a work form of materials, location map (keyless embed) with "updated by", customer history → Past visit dialog, voice messages, timeline, cancel / edit / make project / delete |
| Public service report | ref | ✅ | `/r/service/:token` (signed, replaceable link, rate-limited): branch header, timestamps, material, signatures, complaint box, seal; "Review us on Google" only after a manager approves the rating. Settings → Service report per branch; Settings → Bank & cash accounts used on service, warranty and billing payments |
| **Billing** | | | |
| Quotation, Proforma, Invoice, Challan, Credit note | ref | ✅ | Numbered per type and financial year, e.g. `INV/2026-27/0001` |
| GST CGST+SGST vs IGST by state, HSN, per-line discount, round-off | spec + ref | ✅ | Totals computed on the server in paise |
| Approve → convert quotation to invoice, partial payments, balance | ref | ✅ | |
| Printable document / PDF | ref | ✅ | Browser print plus server PDF in Classic, Modern and Thermal templates with UPI QR ([billing.md](modules/billing.md)) |
| Products catalogue | ref | ✅ | |
| Purchases, expenses, vendors, inventory/stock | ref | ✅ | Stock follows documents through the stock ledger; cash and bank accounts; ledgers; credit limits. Branches (multiple stock locations) are not built |
| GST/HSN/sales registers, P&L | ref | ✅ | 11 reports with CSV export |
| **Payments** | ref | ✅ | Period filter, totals by mode, links to the document or ticket |
| **Team** | ref | ✅ | Members, invite, reset password, login activity. **Roles & features** dialog: add a role that "works like" a standard one, grouped checklist (Menus, Actions, Billing, Settings lists, Attendance & pay, Features) of enforced permissions only, people counts, Reset to standard, "also give to people who already have the role". **Per-person features** (grants/revokes) enforced server-side; notifications and pickers follow them. Salary rules per person in Edit member |
| **Staff report** | ref | 🟡 | Leads, wins, value, jobs resolved, to-dos done; funnel, sources, lost reasons, aging, monthly invoicing; CSV export. Calls, field visits and attendance have their own reports in those modules; the combined columns are not added yet |
| **Settings** | ref | ✅ | Business and GST details, invoice terms, auto-assign; issue & job types; lead sources, interests and call-ignore reasons (`settings.lists`); WhatsApp numbers setup (webhook URL and verify token, masked secrets, numbers, labels, quick replies, real webhook log, Test connection); service report; bank & cash; office location for attendance (map, link or lat/lng, current location, distance, late after); My email; backup with month-end reminder; version footer |
| **Profile** | ref | ✅ | Photo, edit details (email change needs the password and re-verification), notification sound (chime), change password, devices and sessions, calendar/Siri links. Notifications panel with type icons and a push "Turn on" banner only when VAPID keys are set |
| **Communications**: email, WhatsApp, templates, bulk | spec + ref | ✅ | [communications.md](modules/communications.md). WhatsApp Cloud API and per-user SMTP/IMAP mail. Needs real credentials; never reports success without the provider accepting. SMS is not built. **Inbox:** number tabs, New/Open/Mine/Unassigned/Closed, 24-hour window pill, emoji and voice notes, auto-lead for new numbers. **Bulk:** monthly safety limits for bulk and template messages, scheduled and free-text (24-hour only) campaigns, pasted numbers, area filter. **Templates:** Marketing/Utility sections, ready-made drafts and usage counts. Quotations and invoices can be emailed with their PDF from the document page |
| **Branches** (multi-brand companies) | ref | ✅ | Settings → Branches; each member has a home branch; the topbar "All branches" switcher narrows lists and dashboard figures; leads, customers, tickets, bills, projects and warranty cases carry a branch (picker on their forms, chip on their pages). Hidden for companies with no branches. WhatsApp numbers and chats are not branch-tagged yet |
| **Call leads** | ref | ✅ | [calls.md](modules/calls.md): Waiting, Missed — call back (clears when anyone calls back), Added, Already leads, Ignore approval, Ignored; incoming/outgoing/missed toggles; SIM tracking per staff; staff phone cards with sync warnings. The Android app (`frontend/android`) sends calls from the phone (This phone panel); `CALLS_APP_DOWNLOAD_URL` sets the download link |
| **AI calls** | request | ✅ (off by default: `AI_CALLS_ENABLED=true` switches it on; needs a Bolna account and number to place real calls) | [ai-calls.md](modules/ai-calls.md): upload Excel/CSV, see what the CRM knows about each person, one call at a time in calling hours by the company's Bolna voice agent (English, Tamil, Hindi; says it is an AI), retries, transfer in office hours or a call-back to-do, transcript read into notes, follow-ups, to-dos and new leads as the campaign owner, do-not-call list, test call. Without Bolna nothing is called; without `AI_PROVIDER` calls are saved with Bolna's summary only |
| **Warranty & Service** | ref | ✅ | [serviceops.md](modules/serviceops.md): W&S vendors with GSTIN check (state filled from the code; name lookup only with a configured provider) and opening balance; New/In progress/With vendor/Ready/Converted/Closed/Cancelled tiles; engineer photos and voice notes; editable transport legs; close/cancel with where the material is; technicians can open cases |
| **Deals & multiple pipelines** | spec | ⏳ | Phase 5. Leads currently carry the single pipeline |
| **Calendar views** (week/month) | spec | ⏳ | Phase 5. To-do day view exists |
| **Workflow automation** (BullMQ) | spec | ⏳ | Phase 8. In-process reminder scheduler today |
| **AI assistant** (EN/TA/HI, permission-bound) | spec | ⏳ | Phase 8 |
| **Custom fields / builder** | spec | ⏳ | Phase 9. A `custom` map field exists on leads and customers |
| **Attendance, payroll, holidays** | ref | ✅ | [hr.md](modules/hr.md): GPS/selfie check-in, leave & permission, company leave, payroll with PF/ESI/PT/TDS, slips, advances, holidays and birthdays. **Attendance:** MD overview (today columns incl. at customer site, month tiles, daily chart, most late/absent, ranking with CSV), person calendar with per-person shift rules, Apply (leave full/half day, morning/evening permission, week-off swap), requests from outside the office, Team report, Requests (Waiting / All this month), special leave given, dashboard Today card. **Payroll:** monthly salary with free days, ÷30/÷60 cuts, live "so far" month, slips, print all, send slips, advances and petrol advances, deduction rates (Tamil Nadu PT slabs by default). **Holidays:** office/government/festival/special days per branch with emoji and wish; greeting on the day and reminder the evening before. **Birthday Automation:** at the sending time on the day, the person gets a personal wish on WhatsApp (approved template) and by email (organisation relay), plus one in the app. Everyone else gets a heads-up. Settings, tiles, today and upcoming lists, delivery history with send again. Date of birth and mobile number in Team → Edit member |
| **Field visits** | ref | ✅ | [field.md](modules/field.md): Dashboard, Person, Team today, Month report; day start/end, live GPS km plus km noted by hand during the day, petrol per km in the travel claim, overdue planned visits with directions, "Plan a visit" from a lead |
| **Team chat, Projects** | ref | ✅ | [chat.md](modules/chat.md), [projects.md](modules/projects.md): DMs, groups, voice notes with length, @mentions with notifications, unread badges in the menu, ticket and lead chats created when a second person is involved; projects with team ("Message" per member), kanban, files including those shared in chat, services and bills in History, printable report |
| **Deployment**: Docker, compose, CI, Render, health checks, SPA refresh | spec | ✅ | See README |
| **Demo data** | user request | ✅ | `seedDemo` (in-memory dev database, or `SEED_DEMO=true`): 23 people in 3 branches, 74 leads, 40 customers, ~50 tickets in every status, 27 products, 88 billing documents with payments, purchases and expenses over 3 months, call leads in every tab, WhatsApp chats (no outbound or delivery claims), team chat, three open deals with everything the lead panel shows (WhatsApp chat, discussion, follow-ups overdue / today / upcoming, a planned visit, a sent quotation; `scripts/demo-leads.js`), 8 projects, field days, attendance/leave/payroll for everyone, holidays, issues in every outcome, notes, to-dos and notifications. `tests/seed.test.js` fails on any module seed error |
