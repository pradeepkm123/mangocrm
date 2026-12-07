# Reference audit: rago-crm.onrender.com

**Date:** 2026-12-07
**Method:** The audit used only the reference's publicly served files: the HTML shell, `style.css` and the client JavaScript bundle (about 1 MB). No credentials were used. We did not log in, guess passwords, call authenticated APIs, or bypass the sign-in wall.

**What this means:** We did not see any screen behind the login with live data. The inventory below comes from labels, tab definitions and menu-gating logic in the client source. It records *what exists and how it is organised*, not how each screen behaves with real data. Behaviour that is not explicit in the source is marked *not verified*.

## 1. Product identity

- **Product type:** a mobile-first business CRM for Indian service and trading businesses, combining sales leads, a service desk with technicians, GST billing and HR. It also ships as an installable PWA (manifest, apple-touch icons, `theme-color`).
- **Navigation shell:**
  - Dark icon rail or sidebar on the left.
  - Top bar containing the module title, a *Jump to… ⌘K* search, a notifications bell, a **+** quick-create button and an avatar menu.
  - Mobile bottom navigation and a floating **+** button.

## 2. Navigation (exact order, from `NAV` and `menu()` in the bundle)

| # | Key | Label | Shown when |
|---|-----|-------|------------|
| 1 | `todo` | To-do list | everyone except the "Staff" role |
| 2 | `dash` | Dashboard | `dashboard` permission (technicians get `tdash`, their own dashboard) |
| 3 | `jobs` | My Jobs | Technician role only |
| 4 | `pay` | Payments | `pay_overview` |
| 5 | `services` | Services | `services` |
| 6 | `customers` | Customers | `customers` |
| 7 | `team` | Team | `team` |
| 8 | `leads` | Leads | `leads` |
| 9 | `bill` | Billing | `billing` |
| 10 | `owner` | Companies | platform owner |
| 11 | `srep` | Staff report | boss, `dashboard` or `att_team` |
| 12 | `fv` | Field Visits | `field` / `field_team` |
| 13 | `calls` | Call leads | `calls` |
| 14 | `mail` | Mail | plan includes WhatsApp |
| 15 | `chat` | Chat | `chat` |
| 16 | `wa` | WhatsApp | `whatsapp` |
| 17 | `bulk` | Bulk WhatsApp | `whatsapp` + boss or `wa_bulk` |
| 18 | `watpl` | WhatsApp Templates | same as above |
| 19 | `proj` | Projects | `projects` |
| 20 | `wc` | Warranty & Service | `warranty` or technician |
| 21 | `miss` | Issues | support, technician or services |
| 22 | `att` | Attendance | plan includes attendance |
| 23 | `salary` | Payroll / My Salary | `payroll` shows "Payroll"; otherwise "My Salary" |
| 24 | `hol` | Holidays | — |
| 25 | `me` | Profile | everyone |

- **"Staff" role:** gets a reduced menu: Attendance, Chat, My Salary, Holidays, Profile.
- **Plan gating:** menu items are also filtered by subscription plan (`PLAN_MENU`):
  - `whatsapp` covers WhatsApp, Bulk WhatsApp, Templates and Mail.
  - `attendance` covers Attendance and Salary.
  - `field` covers Field Visits.
  - `leads` covers Leads, Call leads and Projects.
  - `billing` covers Billing.
  - `service` covers Services, Payments, Warranty, My Jobs and the technician dashboard.

## 3. Module inventory (from tab and label definitions)

### Service desk ("Services" / "My Jobs")

- **Tabs:** All jobs · New jobs · In progress · Pending · Awaiting payment · Done. Each tab has its own colour.
- **Status values:** New Ticket, Work Not Started, On-Process, Work Pending, Awaiting Payment, Resolved.
- **Ticket fields:** technician and helper assignment, issue type, charges and payment.

### Leads

- **Stages:** each stage has a colour (see the design system).
- **Lead activity:** follow-ups, calls ("Call leads") and campaign results:
  - Sent, Opened, Replied, Did not reply, Read with no reply.
  - Added to leads, Already leads.

### Billing

- **Tabs (in order):** Overview · Insights · Invoices · Quotations · Proforma · Challans · Credit notes · Purchases · Expenses · Products · Inventory · Customers · Vendors · Reports · Settings.
- **Reports:**
  - Sales register, GST summary (sales), HSN summary, Item-wise sales & profit, Customer-wise.
  - Payments, Stock.
  - Purchase register, GST summary (purchases), Expenses, Profit & loss.
- **Print templates:** Classic (bordered GST table), Modern (colour header), Thermal 3-inch.
- **Stock filters:** In stock / Low stock / Out of stock. Supports **branches** and **brands**.

### Dashboard (chart titles found)

- Money collected per day
- Money received by payment mode
- Open tickets by status
- Tickets by issue type
- Open leads by stage
- Leads by source
- Calls per day
- Messages per day
- Campaign result

**Date presets:** Today, Yesterday, Last 7 days / This week, This month, Last month, This quarter, This year / This FY, Last FY, Custom dates.

### Staff report

"How much each person did — leads, quotations, calls, services, field visits and attendance". It has a date-range filter and a print button.

### HR

- **Attendance:** attendance, leave and permission requests, holidays and office holidays.
- **Attendance rankings:** Most absent, Most late, Most hours, Best attendance.
- **Payroll:** PF (employee 12%), ESI (0.75%), Professional Tax, Income tax (TDS), and bank details (account, IFSC, branch, UPI ID).

### Communications

- WhatsApp chats and messages, a bulk WhatsApp sender with templates, Mail, internal Chat, and an Inbox.
- **Message delivery states:** Sending, Sent, Failed / skipped, Stopped.

### Other

Projects, Warranty & Service, Issues, Files, Notifications, Companies (multi-tenant owner console).

## 4. Visual language (from `style.css`)

| Token | Value |
|---|---|
| Accent | `#7c5cff` (violet), secondary pink `#ff4d8d` |
| App background | `#f5f4fb` (light lavender-grey) |
| Sidebar | `#0c0b16` (near-black) |
| Panel radius | 22px; buttons and inputs about 12px |
| Font | Jost (Google Fonts) |
| Page header | small uppercase coloured *kicker*, large bold title with one accent-coloured word, muted subtitle |
| Status tabs | rounded cards with a coloured top border and count |

## 5. Not accessible (documented, not invented)

The following exist in the reference's menu but could not be observed. We only know their names and tabs; their actual workflows, validation rules and data were **not verified**:

- WhatsApp, Bulk WhatsApp, Templates and Mail sending, plus the provider integrations behind them.
- Attendance capture (selfie/geo is unknown), leave approval flows, payroll computation details.
- Field Visits (GPS tracking is unknown), Call leads (telephony provider unknown), Chat.
- Projects, Warranty & Service, Issues.
- Inventory, purchases, vendors, expenses and branch handling.
- Billing Insights and the exact print template layouts.

These are scheduled as later phases in [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md). We will design them from the requirements, not by copying the reference.

## 6. Decisions

1. **Build the overlapping core first:**
   - Auth and multi-tenancy, roles and permissions.
   - Dashboard, To-do, Leads, Customers, Services.
   - Billing (quotation → invoice → payment), Payments, Team, Staff report, Settings, Audit, Companies.
2. **Match navigation order, page-header pattern, status tabs, stage colours, date presets and the mobile bottom nav.** Use **our own** brand:
   - Name via `VITE_APP_NAME`, default "Orbit CRM".
   - Our own logo mark.
   - Accent `#6d4aff`.
   - Font Plus Jakarta Sans.
3. **Write all code independently.** No reference source, assets, images or text are copied into this repository.
