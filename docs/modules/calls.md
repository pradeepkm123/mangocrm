# Call leads and calling lists

Module `calls` (backend `backend/src/modules/calls`, frontend `frontend/src/features/calls`, page `/calls`). Plan feature: `leads`.

## What it does

- **Phones (devices)**: a staff member registers a phone and gets a device token (`cdv_…`). The MangoFlo Android app does this itself: Call leads → Phones → This phone → "Set up this phone" registers the phone for the person signed in (`POST /calls/devices`) and keeps the token on the phone ([android-app.md](android-app.md)). It can also be done on the web page (Phones → Register a phone), for another app that implements the upload format below. The token is shown once, stored only as a SHA-256 hash, and can be revoked ("sign out"). At most 5 active phones per person. `calls.manage` can register a phone for someone else. Each phone shows its model, the SIMs seen in its uploads, the last sync ("read N calls · N new") and a warning when it has not synced for over a day.
- **SIM tracking**: per staff member, a manager (`calls.manage`) chooses *All SIMs*, *SIM 1* or *SIM 2*. Calls from an untracked SIM are stored (and counted in the report) but never become call leads or missed calls. Calls without SIM data are treated as tracked.
- **Ingestion**: the Android app (or another app) on the phone reads the call log and uploads it to the public endpoint with `Authorization: Device <token>`. Batches of up to 500 calls; idempotent by phone + number + start time; 30 requests a minute per token. The device is refused if revoked, the staff account is inactive, the organization is suspended, the plan lacks `leads` (402) or the role lost `calls.view`.
- **Classification** (Settings → *Incoming calls*, *Outgoing calls*, *Missed calls*): incoming and outgoing calls at least the minimum length, with numbers that are not a lead, customer or staff member, become **call leads** (*Waiting*); with an existing lead's number they are *Already leads*. Outgoing capture is off by default. Missed and rejected calls of any length (and any caller) are listed under **Missed — call back**. Everything else is only logged for the report.
- **Missed — call back**: a missed call clears itself (*called back*) when anyone in the company later has an outgoing call, or an answered incoming call, with that number, whether the call is uploaded by a phone or logged by hand. The first such call is recorded with who made it and when. *Mark called back* does it by hand (for a call-back made outside the call log) and clears every open missed call from that number.
- **Review**: *Add to leads* creates the lead through the lead service with source **Call** (or links the existing lead with that number — no duplicate). When the organization keeps a list of lead sources without "Call", it is added to the list. A called-back unknown number can also be added. *Ignore* needs a reason from the managed list. With `calls.manage` the ignore is immediate; otherwise it waits for a manager's approval (approve / send back) and the requester can withdraw it. Managers can undo an ignore.
- **Manual logging**: calls can be logged by hand (same classification, no SIM filter) and deleted by whoever logged them (or `calls.manage`). Phone-captured calls cannot be deleted, only ignored.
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
| PUT | `/calls/track/:userId` `{ track: "all" \| "sim1" \| "sim2" }` | `calls.manage` (within scope) |
| GET | `/calls?status&direction&userId&q&from&to` · `/calls/counts` | `calls.view` (others' calls: `calls.view_team` within scope) |
| POST | `/calls` (log by hand) · DELETE `/calls/:id` | `calls.view` |
| POST | `/calls/:id/accept` | `calls.view` + `leads.create` |
| POST | `/calls/:id/ignore` · `/calls/:id/undo` | `calls.view` (undo of an approved ignore: `calls.manage`) |
| POST | `/calls/:id/decide` | `calls.manage` |
| POST | `/calls/:id/called-back` | `calls.view` (calls the person can see) |
| GET | `/calls/report?from&to` · `/calls/report/export` | `calls.view` (own figures unless `calls.view_team`) |
| GET | `/lead-lists` · `/lead-lists/:id` | `leads.view` (all lists with `lead_lists.manage`, otherwise own) |
| PATCH | `/lead-lists/:id/items/:leadId` | `leads.view` (assignee or manager) |
| POST | `/lead-lists` · `/lead-lists/preview` · `/lead-lists/:id/items` | `lead_lists.manage` |
| PATCH / DELETE | `/lead-lists/:id` · DELETE `/lead-lists/:id/items/:leadId` | `lead_lists.manage` |

Upload body: `{ "deviceModel", "calls": [{ "number", "direction": "incoming|outgoing|missed|rejected", "startedAt", "durationSec", "name", "simSlot", "simLabel" }] }` → `{ received, created, duplicates, invalid, callLeads, missed, calledBack }`. `deviceModel` (optional, per upload) is stored on the phone. `simSlot` (optional) is 1 for the first SIM slot, 2 for the second; `simLabel` (optional) is the SIM's name on the phone; a label "SIM 2" without a slot counts as slot 2.

`GET /calls/ingest` returns the phone (with its model), its owner, `minCallSeconds`, `capture: { incoming, outgoing, missed }` and the tracking choice `track` (`all`, `sim1`, `sim2`) with `trackSimSlot` (1, 2 or null), so the app can check its setup and upload only what matters.

## Settings (`calls.settings`, `calls.manage`)

| Key | Default | Meaning |
| --- | --- | --- |
| `minCallMinutes` | 1 | Shorter incoming calls never become call leads |
| `reasons` | Personal call, Wrong number, Spam / promotional call, Vendor or supplier, Existing customer – no new enquiry, Job enquiry | Ignore reasons to choose from |
| `incomingCalls` | true | Incoming calls can become call leads |
| `outgoingCalls` | false | Outgoing calls can become call leads |
| `missedCalls` | true | Missed and rejected calls are listed under "Missed" until someone calls back |

`GET /calls/settings` also returns `appDownloadUrl`, from the `CALLS_APP_DOWNLOAD_URL` environment variable (http/https only, otherwise null). The Phones tab shows "Download app" only when it is set, and "Ask your admin for the app link" otherwise.

Per staff member (`calls.track`, stored per user): `track` — `all` (default), `sim1` or `sim2`.

## Known limits

- Calls are captured automatically only on phones with the MangoFlo Android app set up ([android-app.md](android-app.md)). Without it the page says so and offers manual logging.
- Changing the minimum length, the capture switches or a SIM tracking choice applies to calls received afterwards; existing calls are not re-classified.
- iPhone does not let apps read the call log, so automatic capture is Android only.
- An accepted call cannot be undone from here (the lead stays; delete or edit the lead instead).
- Numbers are compared on the national number (+91 / leading 0 removed, spaces and dashes ignored). Numbers with fewer than 6 digits (short codes) are never matched to a lead or customer.
- Call history is not yet shown on the lead detail page, and calls are not on the dashboard (see the integration notes in the report).
