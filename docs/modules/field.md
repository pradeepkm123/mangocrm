# Field Visits

Module `field` (backend `backend/src/modules/field`, frontend `frontend/src/features/field`, page `/field-visits`). Plan feature: `field`.

## What it does

- **Day**: a field person starts the day (GPS fix, optional odometer photo and reading), the website sends GPS points while it is open (the MangoFlo Android app also with the screen off), and the day is ended (GPS fix, optional odometer photo). The server computes the distance from the accepted track (haversine), and the allowance = km × rate per km. The rate is frozen on the day when it ends.
- **Track filtering** (server side): points less accurate than the minimum accuracy, in the future, before the day started, out of order, or implying a speed above the maximum are dropped; moves shorter than the GPS noise (15–50 m) are skipped. Counts of accepted/dropped points are kept on the day.
- **Manual km**: the person (or `field.manage`) can override the km with a reason; the GPS km stays visible next to it.
- **Visits**: check in at a customer or lead — search, or create one on the spot with a duplicate-phone check across customers and leads (409 with `details.duplicates`, "create anyway" allowed). Optional photos (required when the setting says so), GPS stamp, purpose. Check out with an outcome, notes, photos and an optional next step: a lead follow-up date or a to-do (created through the task service). Notes are added to the lead/customer when the caller may edit it. One open visit at a time; a day cannot end with an open visit.
- **Plans**: a manager assigns a customer/lead, date and note to a person (the customer/lead picker, here and at check-in, lists the latest customers and leads with their details as soon as it opens — All / Customers / Leads, Show more — and searches as you type); the person sees today's plan and checks in from it (the plan becomes *visited*). Plans can be moved or cancelled with a reason.
- **Team view**, **month view**, **report** (per person: days, visits, new customers/leads, time on site, GPS km, km counted, allowance; CSV export).
- **Auto end** job (`field.autoEnd`, every 30 min): days left running on a previous date are closed at the last known point; open visits are closed too and flagged `autoClosed`.

## Endpoints (`/api/v1`)

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/field/meta` | `field.use` or `field.view_team` |
| GET | `/field/settings` | `field.use` or `field.view_team` |
| PUT | `/field/settings` | `field.manage` |
| GET | `/field/day?date&userId` | `field.use` or `field.view_team` (others' days need `field.view_team` within scope) |
| POST | `/field/day/start` | `field.use` |
| POST | `/field/day/end` | `field.use` |
| POST | `/field/track` | `field.use` (batches of up to 500 points) |
| POST | `/field/days/:id/manual-km` | `field.use` (own day) or `field.manage` |
| GET | `/field/targets?q&kind&limit&phone` (customers and leads to visit, newest first, with company, phone, address, a lead's stage, priority and assignee, and past visits; `q` of 2+ characters searches, without it the latest are listed; `kind` `customer` or `lead`; `limit` 1–100, default 20; `phone` runs the duplicate check) | `field.use` or `field.view_team` |
| POST | `/field/visits` | `field.use` (check in) |
| POST | `/field/visits/:id/checkout` | `field.use` |
| GET | `/field/month?month&userId` | `field.use` or `field.view_team` |
| GET | `/field/team?date` | `field.view_team` |
| GET | `/field/report?from&to` · `/field/report/export` | `field.view_team` |
| GET | `/field/plans` | `field.use` or `field.view_team` |
| GET | `/field/for/:kind/:id` (kind `lead` or `customer`: its planned and done visits, people in the caller's field scope only; the record must be visible) | `field.use` or `field.view_team` |
| POST/PATCH/DELETE | `/field/plans(/:id)` | `field.view_team` |

Team access follows the role scope (`all` / `team` / `own`): another person's data returns 403 if they are outside the caller's team, 404 if they are not in the organization.

## Settings (`field.settings`, `field.manage`)

| Key | Default | Meaning |
| --- | --- | --- |
| `ratePerKm` | ₹0 | Travel allowance per km (stored in paise) |
| `minAccuracyM` | 100 m | GPS points less accurate than this are dropped |
| `maxSpeedKmh` | 150 | Jumps faster than this are dropped |
| `requireCheckinPhoto` | false | A photo is required to check in |
| `trackingIntervalSec` | 60 | How often the app sends GPS points |

## Known limits

- In a browser, tracking runs only while the page is open (browsers stop GPS in the background). The MangoFlo Android app records the route with the screen off, showing a "Field day running" notification, and sends the points when it is next opened ([android-app.md](android-app.md)). Gaps are bridged by a straight line, so distance may be under-counted; manual km with a reason covers this.
- No companion/native app; no geofence check that the person is really at the customer's address (the check-in GPS position is stored and shown on the map for review).
- The allowance is reported (and exported) but is not pushed into payroll automatically.
- Maps need network access to the tile server used by the shared `MapView` component.
