# Communications: WhatsApp and Mail

Backend: `backend/src/modules/whatsapp`, `backend/src/modules/mail`. Frontend: `frontend/src/features/whatsapp`, `frontend/src/features/mail`.
Plan feature `whatsapp` gates all of it (API answers 402 `PLAN_UPGRADE_REQUIRED` otherwise).

## Pages and permissions

| Page | Menu order | Permission |
| --- | --- | --- |
| Mail (`/mail`) | 140 | `mail.use` (relay settings: `mail.manage`) |
| WhatsApp inbox (`/whatsapp`) | 160 | `whatsapp.view`; reply, notes, labels, assign self: `whatsapp.send`; settings, numbers, labels, quick replies, assign others: `whatsapp.manage`; lead from chat: `leads.create` |
| Bulk WhatsApp (`/whatsapp/bulk`) | 170 | `whatsapp.bulk` (do-not-message edits: `whatsapp.manage`) |
| WhatsApp Templates (`/whatsapp/templates`) | 180 | view: `whatsapp.view`; create/submit/delete/refresh: `whatsapp.templates` |

## WhatsApp (Meta Cloud API)

**Setup (Inbox → Settings, `whatsapp.manage`):**
1. In Meta Business settings, create a system user token with `whatsapp_business_messaging` and `whatsapp_business_management`. Paste it, with the app secret (Meta app → Settings → Basic), and save. Both are stored encrypted (`setSecret`). An empty field keeps the stored value.
2. Add each number with its Phone number ID and WhatsApp Business Account ID (Meta app → WhatsApp → API setup).
3. Copy the callback URL `…/api/v1/whatsapp/webhook/<hookKey>` and the verify token into Meta app → WhatsApp → Configuration. Subscribe to `messages` and `message_template_status_update`.
4. Press **Test connection**. It calls Graph for every number and checks `subscribed_apps` for every account. The page shows Meta's real answers.

**How it works:**
- Webhooks are public and addressed by a random hook key. Every POST is checked with HMAC-SHA256 over the raw body using the app secret; a bad signature gets 401 and is recorded for the settings page.
- Inbound media is downloaded through Graph into file storage (`purpose: whatsapp.inbound`). If a download fails, the error is kept and "Download again" retries it.
- Outgoing messages are saved as `sending` and become `sent` only when Graph returns a message id. Status webhooks then move them to `delivered`, `read` or `failed`; a status never moves backwards. A rejected message keeps Meta's error and can be retried.
- Free-form replies are allowed only within 24 hours of the customer's last message. The server enforces this (409 `TEMPLATE_REQUIRED`); after that, only approved templates can be sent.
- Chat visibility is set per organisation:
  - `mine_new` (default): own or team chats by role scope, plus unassigned chats.
  - `mine`: own or team chats only.
  - `all`: every chat.
  - Numbers can also be limited to selected people.
- Auto-replies are set per number: keyword replies, a welcome message (first message, or first after 24 hours of silence) and an away message (IST working hours). They are sent only inside the 24-hour window and only while WhatsApp is connected. The away message goes out at most once per 12 hours per chat.
- Templates can be saved as local drafts or submitted to the number's WhatsApp Business Account. The `whatsapp.templateWatch` job (every 10 minutes) and the status webhook refresh their review status.
- Bulk campaigns:
  - Setup: an approved template, a mapping for each blank (data field or fixed text, with a fallback), and an audience of leads (by stage, priority, source or assignee), customers (by tag), a CSV file, or an earlier campaign's non-repliers, read-no-reply or failed recipients.
  - Before sending: a preview counts duplicates, invalid numbers, opt-outs and missing values, and you can send one real test.
  - Sending: the `whatsapp.bulkSend` job (every 20 s) claims recipients atomically at the chosen rate. Campaigns can be stopped and resumed. A campaign stops itself, with a reason, if the connection, number or template becomes unusable.
  - Results: sent, delivered, read, replied, did not reply, read but no reply, failed, skipped, added to leads and already leads. Results can be exported to CSV.
  - Opt-outs: STOP, UNSUBSCRIBE, STOP ALL, OPT OUT and OPTOUT put the sender on the do-not-message list; START removes them.
- Usage (Inbox → Usage) shows, per number and month: messages received, sent, templates, bulk, failed, chats, and Meta conversations by pricing category (from status webhooks).
- Seed data: one number labelled "Sample number (demo data)" (it cannot send), three demo chats with incoming messages and staff notes, labels, quick replies, and three template drafts. Nothing in the seed is presented as sent by Meta.

**Env:**
- `WHATSAPP_GRAPH_BASE` (default `https://graph.facebook.com`; only for a test double)
- `WHATSAPP_GRAPH_VERSION` (default `v21.0`; can also be set per organisation in settings)

## Mail

- Each user connects their own mailbox: SMTP to send, IMAP to read (optional). The password is stored encrypted per user.
- **Save and test** runs a real SMTP `verify` (EHLO + AUTH) and an IMAP login, and shows the server's answer.
- The organisation relay (`mail.manage`) is the fallback for users without a mailbox. Mail goes out from the relay address, with Reply-To set to the user.
- With neither, the API answers 409 `MAIL_NOT_CONFIGURED`.
- `POST /mail/send` sends to, cc and bcc, with attachments the user uploaded (`purpose: mail.attachment`). Every attempt is logged with the server response (`MailLog`). A refusal returns 502 `MAIL_SEND_FAILED` and is logged as failed. Without a mailbox or relay it returns 409 `MAIL_NOT_CONFIGURED` and nothing is logged.
- `related: { kind: lead|customer|service|billing, id }` records what the email is about; the caller must be able to see that record. With `attachPdf: true` and a billing document, the server renders the document's PDF and attaches it.
- **Send by email** on a quotation or invoice opens the compose window prefilled from `GET /mail/drafts/billing/:id` (customer email, "Invoice INV-… from <company>", number, date, total, amount due). The document then shows "Emailed <date> to <address>" from `GET /mail/related/billing/:id`.
- On lead and customer pages, **Email** opens the same compose window. A `mailto:` link is used only when the person cannot send from the CRM.
- Optionally, a copy of each sent email is appended to the IMAP Sent folder.
- The Inbox and Sent tabs read over IMAP, newest first, 25 per page. Opening a message:
  - parses it and marks it seen;
  - links the sender to a lead or customer by email;
  - serves attachments for download;
  - shows HTML in a sandboxed iframe, with remote images blocked until the reader allows them.
- Mail servers on private or loopback addresses are refused. Connections go to the IP address that was checked. Set `MAIL_ALLOW_PRIVATE_HOSTS=true` for a local test server.
- **For other modules:** `import { send } from 'backend/src/modules/mail/service.js'` and call `send(ctx, { to, subject, text, attachments: [{ filename, content, contentType }], related: { kind, id } })`.

## Endpoints

- **WhatsApp:** `GET /whatsapp/status`
  - settings: `GET|PUT /whatsapp/settings`, `DELETE /whatsapp/settings/credentials`, `POST /whatsapp/settings/rotate-webhook|test`
  - numbers and lookups: `POST|PATCH|DELETE /whatsapp/numbers[/:id]`, `GET /whatsapp/usage`, `GET /whatsapp/people`
  - threads: `GET|POST /whatsapp/threads`, `GET|PATCH /whatsapp/threads/:id`, `POST /whatsapp/threads/:id/read|messages|notes|lead`
    (`GET /whatsapp/threads?leadId=&phone=` lists a lead's chats — linked to it or on its number — within the usual chat visibility; `POST /whatsapp/threads` takes an optional `leadId` to link a chat started from a lead)
  - messages: `POST /whatsapp/messages/:id/retry|fetch-media`
  - labels and quick replies: `/whatsapp/labels`, `/whatsapp/quick-replies` (CRUD)
  - templates: `GET|POST /whatsapp/templates`, `POST /whatsapp/templates/sync`, `PUT /whatsapp/templates/:id`, `POST /whatsapp/templates/:id/submit`, `DELETE /whatsapp/templates/:id`
  - campaigns: `GET|POST /whatsapp/campaigns`, `POST /whatsapp/campaigns/preview|test`, `GET /whatsapp/campaigns/:id[/export]`, `POST /whatsapp/campaigns/:id/stop|resume`
  - opt-outs: `/whatsapp/optouts` (list, add, remove)
  - public webhooks: `GET|POST /whatsapp/webhook/:hookKey`
- **Mail:**
  - own mailbox: `GET|PUT|DELETE /mail/me`, `POST /mail/me/test`
  - relay: `GET|PUT|DELETE /mail/relay`, `POST /mail/relay/test`
  - sending and log: `POST /mail/send`, `GET /mail/log`, `GET /mail/drafts/billing/:id`, `GET /mail/related/:kind/:id`
  - reading: `GET /mail/inbox?folder=inbox|sent`, `GET /mail/messages/:uid`, `POST /mail/messages/:uid/seen`, `GET /mail/messages/:uid/attachments/:index`

## Known limits

- Templates with a photo, video or document header cannot be sent from the CRM yet (they are listed but blocked).
- One access token per organisation; all numbers must be reachable with it.
- The global `/api` rate limiter also applies to the webhook endpoint. Very high inbound volume may need a higher limit for that path.
- The composer sends files and text; it does not record voice notes.
- IMAP attachments are fetched again from the mail server on every download; nothing is cached.
- Usage counts come from the CRM's own records and Meta's status webhooks. Meta's invoice is the billing source of truth.
