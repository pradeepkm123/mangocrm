# Call leads and calling lists

Module `calls` (backend `backend/src/modules/calls`, frontend `frontend/src/features/calls`, page `/calls`). Plan feature: `leads`.

## What it does

- **Phones (devices)**: a staff member registers a phone and gets a device token (`cdv_…`). The token is shown once, stored only as a SHA-256 hash, and can be revoked ("sign out"). At most 5 active phones per person. `calls.manage` can register a phone for someone else.
- **Ingestion**: a companion app on the phone reads the call log and uploads it to the public endpoint with `Authorization: Device <token>`. Batches of up to 500 calls; idempotent by phone + number + start time; 30 requests a minute per token. The device is refused if revoked, the staff account is inactive, the organization is suspended, the plan lacks `leads` (402) or the role lost `calls.view`.
- **Classification**: incoming calls at least the minimum length from numbers that are not a lead, customer or staff member become **call leads** (*Waiting*). Incoming calls from an existing lead are *Already leads*. Everything else is only logged for the report.
- **Review**: *Add to leads* creates the lead through the lead service (or links the existing lead with that number — no duplicate); *Ignore* needs a reason from the managed list. With `calls.manage` the ignore is immediate; otherwise it waits for a manager's approval (approve / send back) and the requester can withdraw it. Managers can undo an ignore.
- **Manual logging**: calls can be logged by hand (same classification) and deleted by whoever logged them (or `calls.manage`). Phone-captured calls cannot be deleted, only ignored.
- **Report**: per person for a date range — calls, incoming, outgoing, missed, talk time, added to leads, already leads, ignored, waiting; calls per day; CSV export.
- **Calling lists**: named lists of leads (picked by filters with a live count, or one by one) given to a person. Each lead gets a result — to call, called, not reachable, interested, not interested — and a note, which is also added to the lead's notes. Managers can rename, reassign, add/remove leads and delete lists.

## Endpoints (`/api/v1`)

| Method | Path | Permission |
| --- | --- | --- |
| GET / POST | `/calls/ingest` | device token (public route, rate limited) |
| GET | `/calls/settings` | `calls.view` |
| PUT | `/calls/settings` | `calls.manage` |
| GET / POST | `/calls/devices` | `calls.view` (others' phones: `calls.manage`) |
| DELETE | `/calls/devices/:id` | owner or `calls.manage` |
| GET | `/calls?status&direction&userId&q&from&to` · `/calls/counts` | `calls.view` (others' calls: `calls.view_team` within scope) |
| POST | `/calls` (log by hand) · DELETE `/calls/:id` | `calls.view` |
| POST | `/calls/:id/accept` | `calls.view` + `leads.create` |
| POST | `/calls/:id/ignore` · `/calls/:id/undo` | `calls.view` (undo of an approved ignore: `calls.manage`) |
| POST | `/calls/:id/decide` | `calls.manage` |
| GET | `/calls/report?from&to` · `/calls/report/export` | `calls.view` (own figures unless `calls.view_team`) |
| GET | `/lead-lists` · `/lead-lists/:id` | `leads.view` (all lists with `lead_lists.manage`, otherwise own) |
| PATCH | `/lead-lists/:id/items/:leadId` | `leads.view` (assignee or manager) |
| POST | `/lead-lists` · `/lead-lists/preview` · `/lead-lists/:id/items` | `lead_lists.manage` |
| PATCH / DELETE | `/lead-lists/:id` · DELETE `/lead-lists/:id/items/:leadId` | `lead_lists.manage` |

Upload body: `{ "calls": [{ "number", "direction": "incoming|outgoing|missed", "startedAt", "durationSec", "name" }] }` → `{ received, created, duplicates, invalid, callLeads }`. `GET /calls/ingest` returns the phone, its owner and `minCallSeconds` so the app can check its setup.

## Settings (`calls.settings`, `calls.manage`)

| Key | Default | Meaning |
| --- | --- | --- |
| `minCallMinutes` | 1 | Shorter incoming calls never become call leads |
| `reasons` | Personal call, Wrong number, Spam / promotional call, Vendor or supplier, Existing customer – no new enquiry, Job enquiry | Ignore reasons to choose from |

## Known limits

- **The companion phone app is not part of this repository.** Without it no calls are captured automatically; the page says so and offers manual logging. The ingestion contract above is what such an app must implement.
- Changing the minimum length applies to calls received afterwards; existing calls are not re-classified.
- An accepted call cannot be undone from here (the lead stays; delete or edit the lead instead).
- Numbers are compared on the national number (+91 / leading 0 removed, spaces and dashes ignored). Numbers with fewer than 6 digits (short codes) are never matched to a lead or customer.
- Call history is not yet shown on the lead detail page, and calls are not on the dashboard (see the integration notes in the report).
