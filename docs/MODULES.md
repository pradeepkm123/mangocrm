# Building a feature module

This guide is for developers adding a module (Attendance, Field visits, WhatsApp, …) to this repository.

Modules plug in through two registries, so a new module adds files and does not edit shared ones:
- **Backend:** `backend/src/modules/<name>/index.js` is loaded automatically.
- **Frontend:** `frontend/src/features/<name>/module.ts` is loaded automatically.

## Backend

### The module object

```js
// backend/src/modules/attendance/index.js
import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import * as C from './controller.js';
import * as V from './validators.js';

export default {
  key: 'attendance',
  feature: 'attendance',                  // plan feature; every path below is gated (402 PLAN_UPGRADE_REQUIRED)
  paths: ['/attendance', '/leave'],       // URL prefixes this module owns, under /api/v1
  routes(r) {                             // authenticated routes
    r.get('/attendance/today', P('attendance.mark'), C.today);
    r.post('/attendance/mark', P('attendance.mark'), validate({ body: V.mark }), C.mark);
  },
  publicRoutes(r) {},                     // optional: no session (provider webhooks, device ingestion with their own tokens)
  jobs: [{ name: 'attendance.autoClose', everyMs: 15 * 60_000, run: async ({ tenantId, now }) => {} }], // once per active tenant
  seed: async ({ tenant, users, ctxFor }) => {}, // demo data; users = { admin, manager, leader, sales, sales2, tech, tech2, support, staff }
};
```

Routes are mounted on the main `/api/v1` router, so OpenAPI documents them automatically. Pass a permission with `requirePerm` and a zod schema with `validate` for the docs to show them.

Suggested layout inside the folder:
- `index.js`
- `model.js` (Mongoose models)
- `service.js` (business logic: takes `ctx`, never `req`)
- `controller.js`
- `validators.js`

### Rules every module follows

- **Tenancy.**
  - Every schema uses `applyCommon(schema)` from `models/plugins.js`, which adds `tenantId`, soft delete and JSON serialisation.
  - Every query includes `tenantId: ctx.tenantId`.
  - Aggregations must start with `{ $match: { tenantId: ctx.tenantId, … } }`; the guard throws otherwise.
  - Never read a tenant id from the request.
- **Record visibility.**
  - Use `scopeFilter(ctx, ['ownerField', …])` for list queries.
  - Use `findScoped(Model, ctx, id, fields)` for single records.
  - The role scope is `all`, `team` or `own`.
- **Permissions.**
  - Use only keys from `config/permissions.js` (`MODULES`).
  - Gate routes with `requirePerm`; check finer rules in services with `can(ctx, perm)`.
  - A new key needs a catalogue entry, role defaults in `ROLE_ADDITIONS` and a bumped `PERM_VERSION`.
- **References.**
  - Validate referenced ids with `assertTenantRef(Model, ctx, id)` and `assertTenantUser(ctx, userId)` (from `services/helpers.js`).
- **Money and dates.**
  - Money is integer **paise** in the database and in responses. Request bodies take rupees: use `fields.rupees` from `validators/index.js`, which converts to paise; `toMinor / fromMinor` are in `utils/money.js`.
  - Local dates are `YYYY-MM-DD` strings in Asia/Kolkata (`localDate()`).
  - Months are `YYYY-MM`.
- **Validation and errors.**
  - zod schemas live in the module's `validators.js`. Reuse the shared `fields` from `validators/index.js`: `id`, `optId`, `str`, `optStr`, `email`, `phone`, `ymd`, `rupees`, `tags`.
  - Throw `ApiError.badRequest / forbidden / notFound / conflict` (from `utils/errors.js`). Use `ok(res, data)` for responses.
- **Audit and realtime.**
  - Call `audit(ctx, 'module.action', { entity, entityId, summary })` for create, update, delete, approve and export.
  - Call `emitToTenant(ctx.tenantId, 'changed', { entity })` after writes, and `emitToUser(userId, event, payload)` for personal events.
  - Call `notify(tenantId, userId, { type, title, body, link })` for the bell.
- **Never fake success.**
  - If a provider (WhatsApp, SMTP, IMAP, SMS) is not configured, return `{ delivered: false, reason }` or a clear 4xx error.
  - Never store a message as "sent" unless the provider accepted it.

### Shared services

| Need | Use |
|---|---|
| File uploads (photos, voice notes, PDFs) | The client uploads to `POST /files` (multipart `file` + `purpose`, such as `attendance.selfie`). The module receives file ids and checks them with `assertFiles(ctx, ids, { purpose })`. Link them with `linkFiles(ctx, ids, { kind, id })` and return them with `loadFiles(ctx, ids)`. All three are in `services/files.service.js`; the URLs are signed and time-limited. |
| Module settings and secrets | `getSetting / setSetting / getSecret / setSecret / hasSecret` (`services/settings.service.js`). Secrets are AES-256-GCM encrypted, and never returned to clients. |
| Stock changes | `moveStock(ctx, { productId, qty, kind, ref })` (`services/stock.service.js`) is the only way to change `Product.stock`. It refuses to go negative and logs a `StockMove`. |
| Salary deductions / bonuses | `addPayAdjustment(ctx, { userId, month, kind, amount, reason, ref })`. Payroll applies these to the month's slip. |
| "Delete old data" | Add `wipe: [{ key, label, models: ['YourModel'], fileKinds: [] }]` to the module object. A key that already exists (`services`, `billing`, `leads`…) gains your models. Files whose `ref.kind` is one of the models (or `fileKinds`) are deleted with them |
| Plan check in code | `hasFeature(ctx, 'whatsapp')`. What a tenant may use (modules, seats, trial or paid period) is decided in one place: `entitlement(tenant, cfg)` in `services/plan.service.js` |
| Sequence numbers | `nextSeq(tenantId, key)` (`models/core.js`) |
| CSV | `toCsv / parseCsv` (`services/helpers.js`) |
| Email | `utils/mailer.js` (reports `delivered:false` without `SMTP_URL`) |
| Reading the company's inventory software | `withInventory(ctx, async (db) => …)` (`modules/warehouse/connection.js`): `db` is read only (`find`, `findOne`, `aggregate`, `countDocuments`, `distinct`, with a time limit; `$out` and `$merge` are refused). Connection errors become a plain 503 `INVENTORY_UNREACHABLE`, and a 409 `INVENTORY_NOT_CONNECTED` when the Super Admin has not connected it. The address is a secret (`warehouse.connection`); a company that saved none (the demo's sample counts as none) reads the server's `INVENTORY_MONGO_URI` (kept to the companies in `INVENTORY_COMPANY` when set) |

### Tests

- Add `backend/tests/<module>.test.js`.
- Use `useTestApp()`, `newOrg()` and `addMember(org, roleKey)` from `tests/helpers.js`.
- Every module tests at least three things:
  - the happy path;
  - a permission denial (403);
  - cross-tenant isolation (404 for another org's record).
- Run with `npx vitest run` from `E:\…` (capital drive letter on Windows).

## Frontend

```ts
// frontend/src/features/attendance/module.ts
import { lazy } from 'react'
import { Clock } from 'lucide-react'
import type { ModuleDef } from '@/modules'

export default {
  nav: [{ order: 220, to: '/attendance', label: 'Attendance', icon: Clock, kicker: 'HR', perm: 'attendance.mark', feature: 'attendance' }],
  routes: [{ path: '/attendance', perm: 'attendance.mark', feature: 'attendance', element: lazy(() => import('./AttendancePage')) }],
} satisfies ModuleDef
```

### Navigation

- **Menu order** (`order`) follows the reference:
  - 10 To-do, 20 Dashboard, 30 My Jobs, 40 Payments, 50 Services, 60 Customers, 70 Team, 80 Leads, 90 Billing, 95 Price List, 96 Inventory Sales, 100 Companies, 110 Staff report.
  - 120 Field Visits, 130 Call leads, 140 Mail, 150 Chat, 160 WhatsApp, 170 Bulk WhatsApp, 180 WhatsApp Templates.
  - 190 Projects, 200 Warranty & Service, 210 Issues, 220 Attendance, 230 Payroll / My Salary, 240 Holidays, 245 Birthday Automation, 248 Job Vacancies, 1000 Profile.
- **Access:**
  - `perm` may be an array; any one of them grants access.
  - `labelFor(profile)` sets a role-dependent label, such as "Payroll" vs "My Salary".
  - `when(profile)` adds a menu-only visibility rule, such as "My Jobs" for `profile.role.key === 'technician'`.
- **Phones:** every page is reachable from the bottom bar's **More** sheet.

### Building blocks

| Need | Use |
|---|---|
| Page header, panels, tabs, badges, empty states | `components/ui/misc.tsx` (`PageHeader`, `Panel`, `StatTabs`, `Badge`, `Empty`, `ErrorState`, `KV`, `Pagination`) |
| Tables | `components/ui/data-table.tsx` |
| Forms | `components/ui/form.tsx` (`Field`, `Input`, `Select`, `Textarea`, `Segmented`, `Checkbox`) with react-hook-form + zod |
| Dialogs and confirmations | `components/ui/dialog.tsx` (`Dialog`, `Sheet`, `useConfirm`) |
| API | `lib/api.ts` (`get`, `post`, `patch`, `put`, `del`, `qs`, `download`) with TanStack Query. Start query keys with the entity name your backend emits: `emitToTenant(tid, 'changed', { entity: 'attendance' })` invalidates every `['attendance', …]` query (`lib/socket.ts`). |
| Photos, attachments, voice notes | `components/media.tsx` (`PhotoPicker`, `AttachButton`, `FileList`, `VoiceRecorder`) and `lib/files.ts` (`uploadFile`, `uploadPhoto`) |
| Location | `lib/geo.ts` (`getPosition`, `watchPosition`, `haversineKm`, `mapsLink`) |
| Showing a file on the page | `FileViewer` in `features/pricelist/FileViewer.tsx`: picks the viewer by type: `PdfViewer` (PDF.js, loaded only with that page; works in the Android app, which has no PDF viewer of its own), Excel/CSV as a table, Word as text and tables, pictures, text. The readers are in `features/pricelist/office.ts` (on top of the zip reader in `features/billing/xlsx.ts`). Give it a `Blob`, its type and a `key` per file |
| Maps | `const MapView = lazy(() => import('@/components/map'))`, with points and an optional path polyline (OpenStreetMap) |
| Charts | `components/charts.tsx`. Follow the existing chart style: thin marks, recessive grid, tooltips. |
| Money and dates | `lib/utils.ts` (`inr`, `fmtDate`, `ymd`, `addDays`), `lib/money.ts` |
| People picker data | `usePeople()` in `features/shared.tsx` |
| Permissions in components | `useCan()` from `store/auth` |

### UI rules

- **Page header:** small coloured kicker, a bold title, a muted subtitle (`PageHeader`).
- **Status tabs:** rounded cards with a coloured top border and a count (`StatTabs`).
- **Mobile first:** every page works at 375 px width.
- **No dead ends:** no dummy buttons and no "coming soon" routes. Hide what the user can't use. Show a clear message when a provider isn't configured.
- **Accessibility:** wrap every control in `Field` (labels are wired automatically). Icon-only buttons need an `aria-label`.
