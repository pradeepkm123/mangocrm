# AI calls

Module `aicalls` (backend `backend/src/modules/aicalls`, frontend `frontend/src/features/aicalls`, page `/ai-calls`). Plan feature: `leads`. Permission: `ai_calls.manage` (the Super Admin by default; it can be given to other roles in Roles).

Upload a list of people (Excel or CSV). MangoFlo shows what the CRM already knows about each person, then an AI voice assistant phones them one at a time, inside calling hours. After each answered call, the transcript is turned into CRM notes, follow-up dates, call-back to-dos and, if chosen, new leads.

The calls are made by the company's own account at **Bolna** (bolna.ai), a voice-AI service, with the company's voice agent and phone number (Exotel or Plivo, linked in Bolna). MangoFlo places no call and stores no recording itself.

**Off by default.** AI calls runs only when the server has `AI_CALLS_ENABLED=true` (on Render: the service's Environment, then redeploy). While it is off (unset, blank or `false`):
- there is no *AI calls* item in the sidebar, and `/ai-calls` opens the dashboard instead;
- the `/ai-calls` API answers 404, Bolna's call reports are not accepted, and the calling job does not run, so nothing is called;
- Roles does not offer the AI calls permission;
- saved campaigns, calls and the do-not-call list stay in the database and come back when it is switched on again.

## What it does

- **Campaigns.** A campaign has a name, a purpose and a language:
  - Purposes: *Qualify new leads*, *Follow up enquiries*, *Payment reminders*, *Service feedback*.
  - Starting language: English, Tamil, Hindi, or *From the list*. With *From the list*, each row's Language column is used, else English.
  - Nobody picks a language for the conversation itself: with a multilingual Bolna agent, the assistant switches to English, Tamil or Hindi as soon as the person speaks a full sentence in it, and keeps the conversation going. One borrowed word, a name, a number or a greeting does not switch it. Mixed speech (Tamil or Hindi with English) is answered in the same style.
  - It can also carry optional instructions for the assistant (an offer, what not to promise).
  - Qualifying campaigns can *add interested people as new leads*.
- **Upload.**
  - Files: `.xlsx`, read in the browser, or `.csv`. Up to 1000 rows.
  - Columns are matched automatically and can be changed: name, phone, company, email, language, note, amount due.
  - Phones: 10-digit Indian numbers, with or without +91/0. Foreign numbers need a leading `+`.
  - These rows are left out and counted: no number, not a phone number, a number Excel shortened (9.88E+09), a repeated number.
- **What the CRM knows.**
  - Each number is matched to a lead or customer that the person setting up the campaign may see (their lead scope, `leads.view`, `customers.view`).
  - Payment and feedback campaigns prefer a customer; the others prefer an open lead.
  - The preview shows, for a lead: stage, interest, value, follow-up and assignee. For a customer: pending invoices (with `billing.view`), last service ticket (with `services.view`), owner and address.
  - The same facts go into the call brief.
- **Consent.** Saving a campaign requires ticking that the people agreed to be contacted by phone. The consent, who gave it and when are stored on the campaign.
- **Calling.** A background job runs every 30 seconds for each company:
  - It places **one call at a time for the whole company**: the oldest running campaign first, lowest row first.
  - It calls only on the calling days, inside the calling hours (India time, 09:00–21:00 at most; default 10:00–19:00, Monday–Saturday).
  - A number on the **do-not-call list** is never called; such rows are skipped at upload and checked again before each call.
  - Unanswered, busy, voicemail and failed calls are tried again after the gap (default 2 hours), up to the tries limit (default 3). The gap counts from the last try.
- **Talking to a person.**
  - Inside office hours, with an office number set, the brief tells the assistant it may transfer the call (Bolna's transfer tool).
  - Otherwise it agrees a call-back time, and MangoFlo adds a call-back to-do.
- **After the call.**
  - Bolna posts to the company's private report link. MangoFlo treats the post only as a nudge: it reads the call record back from Bolna's API with the company's key. Then it reads the transcript with the server's AI (`AI_PROVIDER`, the same setting as MangoFlo Guide).
  - All writing is done as the campaign owner, so only what their role allows is written:
    - a **note** with the summary on the lead (`leads.edit`) or customer (`customers.edit`);
    - for qualify and follow-up campaigns, the lead's **follow-up date** and **priority** (from the interest), and *New Enquiry → Contacted*;
    - a **new lead** (source *AI call*) for an interested person not in the CRM, when the campaign asks for it (`leads.create`; an existing number is never duplicated);
    - **to-dos** (`tasks.create`; to others only with `tasks.assign`): call back (High, on the agreed day and time), check a promised payment (on the promised date), complaint (High, the day of the call). They go to the lead's assignee, else the customer's owner, else the campaign owner.
  - Someone who asks not to be called is added to the do-not-call list whatever the owner's role.
  - Everything written is listed on the call ("Written to the CRM").
- **Without the AI.** With `AI_PROVIDER` empty, calls are still made and saved with Bolna's own summary, which becomes the note. No fields are guessed.
- **Results.** Each campaign shows progress, outcome counts (interested, call back, promised to pay…) and every person's call. Each call shows the result, what was written, the transcript and a link to Bolna's recording, which opens in a new tab: the page plays only MangoFlo's own files. Calls can be tried again or skipped.
- **Controls.**
  - Start or resume needs Bolna connected, and answers 400 listing what is missing.
  - Pause: a call already on finishes and is saved.
  - Cancel stops waiting calls. Delete works for drafts and finished or cancelled campaigns; it keeps CRM notes and the do-not-call list.
- **Stops by itself (paused, with the reason, and the owner is notified)** when:
  - Bolna refuses the key (401/403);
  - Bolna reports low credit (`balance-low`, 402);
  - the agent is not found (404);
  - the owner loses `ai_calls.manage` or the plan loses `leads`.
- **Waits** when:
  - Bolna is busy, which includes a number still being activated (429): 2 minutes;
  - Bolna can't be reached or has a server error (5xx): 5 minutes.
- **Timeouts.** A timeout is never retried automatically: Bolna may have taken the call, and a second ring would bother the person. The row is marked failed with the reason.
- **Watchdog.**
  - A call with no final report is checked with Bolna after 10 minutes and marked failed after 90.
  - Results interrupted while being saved are processed again after 15 minutes.
  - A row taken by a server that then restarted is marked failed with the reason.

## Honesty and safety rules

- The agent prompt and welcome message (Settings → *Set up your Bolna agent*, with copy buttons) make the assistant:
  - say in its first sentence that it is an AI assistant, and admit it if asked;
  - never invent prices, offers or dates that are not in the brief;
  - end politely on "do not call me" or a wrong number.
- Payment reminders tell it never to threaten, and never to ask for card numbers, UPI PINs, OTPs or passwords.
- CRM facts in the brief are marked as data, not instructions. The transcript reaches the reading AI inside a block whose angle brackets are replaced. That AI gets no tools, and its JSON is checked field by field; dates before the call day are dropped.
- The Bolna API key is stored encrypted (settings secret), shown only as `••••1234`, and never sent back to a browser.
- The report link carries a random token; only its SHA-256 is stored for the lookup. *Make a new link* invalidates the old one.
- No call is ever reported as made unless Bolna accepted it. Demo campaigns (`sample: true`, "(demo data)") cannot be started or retried, and the job never touches them.

## Before real calls: what the company must do

1. Switch it on: `AI_CALLS_ENABLED=true` on the server. Create a Bolna account and add credit.
2. In Bolna, create a voice agent:
   - paste the agent prompt and welcome message from Settings;
   - recommended: make it multilingual (Bolna's `multilingual_config`): languages `en`, `ta` and `hi`, starting language `en`, switching `requested_or_auto_detected`, and for each language the prompt and welcome message from Settings → *Multilingual agent*. Each language needs speech recognition and a voice that support it; Bolna documents Sarvam (`saaras` recognition, `bulbul` voices) for Tamil, and one Sarvam voice can speak all three, so the voice stays the same when the language changes. Bolna switches the prompt, voice and recognition together, so the prompts do not tell the assistant when to switch;
   - set the webhook URL to the report link from Settings.
3. Link a phone number to the agent (Exotel or Plivo in India). For transfers, add the office number to the agent's transfer tool.
4. In MangoFlo, AI calls → Settings:
   - save the API key and agent ID (and the caller number, if not the agent's default);
   - make a **test call** to your own phone.
5. Optional: set `AI_PROVIDER` (and its model and key) on the server, so transcripts are read into CRM fields.
6. **Indian telecom rules (TRAI).** Confirm these with your telephony provider before calling customers; MangoFlo cannot check them:
   - DLT registration of the business and headers;
   - automated (robo) calling declared to the provider;
   - 140-series numbers for promotional calls and 1600-series numbers for service and transactional calls, as your provider assigns;
   - calling only people who consented, and honouring DND preferences.

## Settings

| Setting | Default | Notes |
| --- | --- | --- |
| API key | — | Bolna → Developers → API keys. Encrypted. `null`/empty removes it |
| Agent ID | — | Letters, digits and dashes |
| Caller number | empty | E.164 (`+91…`); empty uses the agent's number |
| Assistant's name | Anu | Spoken in the opening line |
| Calling hours, days | 10:00–19:00, Mon–Sat | India time; must stay within 09:00–21:00 |
| Tries per person, gap | 3, 120 minutes | 1–5 tries; gap 15 minutes to 1 day |
| Office number, office hours | empty, 10:00–18:00 | Transfers only inside office hours and with a number |

## Endpoints (`/api/v1`)

| Method | Path | Permission |
| --- | --- | --- |
| POST | `/ai-calls/hook/:token` | none (Bolna's report; private token; rate limited per address; the record is read back from Bolna) |
| GET / PUT | `/ai-calls/settings` | `ai_calls.manage` (GET also returns `webhookUrl`, `agentPrompt`, `welcomeMessage`, `languages` (`en`/`ta`/`hi` → `{ prompt, welcome }`), `configured`, `missing`, `aiReady`) |
| POST | `/ai-calls/settings/new-link` | `ai_calls.manage` |
| POST | `/ai-calls/test-call` `{ phone, purpose, language }` | `ai_calls.manage` |
| POST | `/ai-calls/preview` `{ csv, mapping?, purpose }` | `ai_calls.manage` |
| GET / POST | `/ai-calls/campaigns` (`?status`) · create: `{ name, purpose, language, instructions?, createLeads?, csv, mapping?, fileName?, consent: true, start? }` | `ai_calls.manage` |
| GET / DELETE | `/ai-calls/campaigns/:id` | `ai_calls.manage` |
| GET | `/ai-calls/campaigns/:id/calls?status&q&page&limit` (`status`: an item status, `open` or `unreached`; no transcripts) | `ai_calls.manage` |
| POST | `/ai-calls/campaigns/:id/start` · `/pause` · `/cancel` | `ai_calls.manage` |
| GET | `/ai-calls/calls/:id` (with the transcript and the CRM details the viewer may see) | `ai_calls.manage` |
| POST | `/ai-calls/calls/:id/retry` · `/skip` | `ai_calls.manage` |
| GET / POST | `/ai-calls/do-not-call` (`?q`) · `{ phone, name?, reason? }` | `ai_calls.manage` |
| DELETE | `/ai-calls/do-not-call/:id` | `ai_calls.manage` |

Item statuses: `pending` (waiting or waiting for a retry), `calling`, `finishing` (results being saved), `done` (reached), `no_answer`, `busy`, `failed`, `skipped`, `cancelled`. Outcomes: `interested`, `not_interested`, `callback`, `promised_payment`, `paid_already`, `feedback_given`, `complaint`, `wrong_number`, `opted_out`, `no_conversation`, `other`.

What Bolna receives per call (`POST https://api.bolna.ai/call`):
- `agent_id`, `recipient_phone_number` (E.164) and `from_phone_number` (if set);
- `agent_data.language` (`en`/`ta`/`hi`): the language a multilingual agent opens in (it still switches during the call); dropped and retried once if the agent has a single language;
- `user_data`: `customer_name`, `company_name`, `agent_name`, `call_language`, `call_purpose`, `call_brief`, `transfer_allowed` (`yes`/`no`), `today`.

`BOLNA_BASE_URL` (optional) points the client at a local test double.

## Data

- `AiCallCampaign`: name, purpose, language, instructions, createLeads, status, blockedReason, fileName, ignoredRows, consent, createdBy, startedAt, finishedAt, sample.
- `AiCallItem`: one per row:
  - the row as uploaded, plus the CRM match;
  - status and attempts;
  - Bolna's execution id and status, duration, cost, recording link, transcript and summary;
  - the read result and how it was read;
  - the list of what was written to the CRM.
- `AiCallOptOut`: do-not-call list, unique per company and number. *Data controls → Delete old data* removes campaigns and calls (category "AI call campaigns, calls & transcripts") but never the do-not-call list.

## Tests

`backend/tests/aicalls.test.js` fakes Bolna and the AI service (nothing leaves the machine). It covers:
- sheet reading;
- the CRM preview;
- consent, and the start refused without Bolna;
- the secret key and private link;
- one call at a time with calling hours;
- the report trusted only through Bolna's API;
- an answered call written to the lead (note, follow-up, priority, stage, call-back to-do);
- retries and giving up;
- new leads, and the do-not-call list from a call;
- AI off, and a pause on a rejected key;
- the owner losing the permission, and demo campaigns;
- tenant isolation.
