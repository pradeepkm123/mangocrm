# Advanced HRMS: company updates, company events, the HR audit history and the confidential-file guard

Built in phases (the plan is `docs/HRMS_PLAN.md`, the owner's brief `docs/HRMS_BRIEF.md`). This page covers phase H0 (the permissions, the module, the audit history, the overview and the guard for confidential files) and phase H1 (announcements and events). Later phases (feedback, complaints, documents, exit, assets and the rest) add their own sections here.

| Part | Folder | Plan feature |
|---|---|---|
| Backend module `hrms` | `backend/src/modules/hrms/` | `attendance` (every path under `/hrms` returns 402 `PLAN_UPGRADE_REQUIRED` without it) |
| Confidential-file guard | `backend/src/controllers/files.controller.js`, `backend/src/services/files.service.js`, `backend/src/modules/hrms/confidential.js` | none |
| Tests | `backend/tests/hrms-engage.test.js`, `backend/tests/hrms-access.test.js`, `backend/tests/hrms-review.test.js` (the adversarial review: requests that got through, and that stay refused) | |

## Who may do what

The plan's access rule wins over the brief. There are two permissions and only two:

- **HR and the Super Admin run everything** (`hrms.manage`). Nobody else can hold it, whatever a role or a personal grant says.
- **Every other employee has four functions only** (`hrms.self`): read news and announcements, see and answer events, send feedback and send confidential complaints. In H1 the first two exist; feedback and complaints come in later phases.
- **Vendors, distributors, dealers and customers see nothing.** Their logins are refused on every `/hrms` route (403 "Not available in the partner portal"), and every HRMS model is closed to a partner's database access too.

Finance, the branch admin, the sales admin and the rest are ordinary employees here: 403 on every manage route.

## What it does

### Announcements (HR writes, employees read)
- **Categories:** Company news, Management announcement, New product information, Employee achievement, Company policy, Festival greeting, Holiday announcement, Training programme, Company event, Emergency announcement, Circular and notice.
- **Priority:** normal, important or urgent. A published important or urgent post notifies with the title prefixed "Important: " or "Urgent: " and carries the priority on the notification.
- **Audience:** everyone, chosen branches (people whose home branch is one of them) or chosen people. It is worked out when it is read, not copied: it covers active, non-partner users who hold `hrms.self`. Widening a published post tells only the people added.
- **Attachments:** up to 10 files per post (pictures, videos mp4 and webm, PDF), uploaded with a purpose starting `news.`. Only HR may upload a `news.*` file.
- **Life of a post:** draft, publish now, publish later (scheduled, up to 366 days ahead), published, archived. A scheduled post is put back to draft with Unschedule. An archived post can be restored, and must be, before it is edited. Only a draft is deleted (409 otherwise): a post that went out is archived instead.
- **Pin** (a pinned post stays at the top of the feed), **expiry** (a day, India time: the post is hidden from employees after it and the page says Expired for HR), **edit** (an edit of a published post is marked "edited"), **comments on or off**, **acknowledgement required**.
- **Tracking per person:** the audience with who has viewed it and who has acknowledged it (filter viewed, not viewed, acknowledged, not acknowledged; search by name). An employee's view is recorded when they open the post (the detail request).
- **Remind them:** a real action. It notifies the people in the audience who have not acknowledged (never the sender), at most once an hour per post (429 `TOO_SOON` after that). The reply says how many were told and through which channels (`channels: { app: n }`), and says nothing is emailed.
- **Comments:** an employee comments on a post that allows it (1000 characters, at most 50 live comments per person per post: 429 `TOO_MANY_COMMENTS` after that) and deletes their own. HR can read every comment and delete any. Switching comments off hides the old ones from employees too (`GET .../comments` answers `enabled: false` and no items); HR still reads them.

### Company events
- **An event:** name, description, place, start, optional end, an invitation image (a `news.*` picture), the audience (the same three modes), and up to three reminders (5 minutes to 14 days before the start).
- **Life of an event:** draft, publish now, publish later, published, cancelled (with a reason, which invitees are told), archived (restore as for posts; only a draft is deleted). `past` and `upcoming` are worked out from the dates.
- **RSVP:** an invitee answers attending, not attending or pending, with an optional note. The answer can be changed until the event is over (its end, or the end of its day, India time, when it has none); a cancelled event takes no answer.
- **Invitees:** HR sees every invitee with their answer, their note and whether they attended (filter by answer and by attended, unmarked or not; search by name), plus counts per answer.
- **Attendance:** HR marks who attended, up to 200 people at a time; a mark can be cleared (`null`). It is kept apart from the answer, so someone who said "attending" and did not come stays visible.
- **Photographs:** HR adds up to 60 photographs of the event (`news.*` pictures) once it has started; invitees see them with the event.
- **Reminders** go to the invitees who have not said they are not attending, once each (see the job).

### The scheduled job
`hrms.engagement` runs every 60 seconds per company and does three things: it publishes the posts and the events whose time has come and tells their audience, and it sends the event reminders that are due. A step that fails is logged and reported as `{ failed: true }`; the other two still run. A post whose last day went by before the job reached it is published (HR sees it expired) but nobody is notified of what they cannot open. Scheduling a post or an event (`publish` with `at`) is one atomic update on the status it was read in, so one the job has just published answers 409 and is never put back to scheduled. Every step claims its record with one atomic update (`status: 'scheduled'` and a due time in the filter, an event reminder's `sentAt` through `$elemMatch`), so two servers or two runs never publish or remind twice. When several reminders are due together (the job was down) only the nearest is sent and the others are marked skipped; a reminder due before the moment the event was last changed (`remindersFrom`) is skipped too.

### The audit history (`GET /hrms/audit`)
Every audited HR action is kept in the company's audit log with an action starting `hrms.`. The history lists them newest first, filtered by the kind of action (a prefix, so `hrms.announcement` takes every announcement action), by the person who did it, by days (India time) and by words in the summary. The reply also lists the kinds of action and the people who have done any, for the filters. An edit is audited whatever it changes: the long or list-like parts (the text, the audience, the attachments, an event's picture and reminders) are compared by a short fingerprint as well as by count, so a rewording of the same length or one branch swapped for another still leaves an entry. Audited actions so far:
- `hrms.announcement.create`, `.update`, `.pin`, `.unpin`, `.publish`, `.schedule`, `.unschedule`, `.archive`, `.restore`, `.delete`, `.remind`, `.acknowledge`, `.comment`, `.comment.delete`
- `hrms.event.create`, `.update`, `.publish`, `.schedule`, `.unschedule`, `.cancel`, `.archive`, `.restore`, `.delete`, `.attendance`, `.photos.add`, `.photos.remove`, `.rsvp`
- `hrms.file.open` (a confidential file opened for HR, see below)

### The overview (`GET /hrms/overview`)
The HR landing page. Every figure is counted from the data when asked: active employees, announcements by state with the pinned ones and the live ones still waiting for acknowledgements, events by state with the upcoming ones and the replies still missing, and the five latest audited actions. Later phases add their own keys.

### Confidential files (purpose `hr.`)
Files with a purpose starting `hr.` (complaints, employee papers, exit documents; later phases) are held to a stricter rule than every other file:
- `GET /files/:id` and `DELETE /files/:id` on one answer 403 once it is linked to a record or for anyone but the person who uploaded it. The uploader sees the metadata only.
- A file's public form never carries the usual 12-hour link (`url: null`).
- A confidential file is opened only through the HR record it belongs to. The opener helper `openConfidentialFile(ctx, fileId, { entity, entityId, summary, action, perm })` in `confidential.js` checks the permission, writes the audit entry first (`hrms.file.open`; if the audit cannot be written the file is not opened: 503 `AUDIT_UNAVAILABLE`) and returns a link that lasts 5 minutes. `sendConfidential` answers with `Cache-Control: private, no-store`.
- The signed `/files/:id/raw` route refuses a link on a confidential file that lasts longer than 5 minutes (plus 10 seconds of slack), wherever the link came from, and never caches it.
- Uploading an `hr.*` file needs `hrms.manage` or `hrms.self`; uploading a `news.*` file needs `hrms.manage`.
- **News files** (purpose `news.*`, the pictures, videos and PDFs of posts and events): `GET /files/:id` answers an employee with the 12-hour link only while the post or event the file is on is theirs to read now (published, not past its last day, addressed to them: `modules/hrms/news-files.js`); otherwise 404, so the files of a draft, a scheduled, an archived or an expired post cannot be fetched by guessing ids. HR and the Super Admin may fetch any. A news file that is on a post or an event cannot be deleted through `DELETE /files/:id` (403): it is taken off through the post or event, where the change is audited. A link already handed out with a feed keeps working until it runs out.

## Endpoints (`/api/v1`)

HR (`hrms.manage`, HR and the Super Admin only):

| Method and path | What it does |
|---|---|
| `GET /hrms/overview` | The HR landing page's counts |
| `GET /hrms/audit` | The HR audit history; query `action`, `userId`, `from`, `to`, `q`, `page`, `limit` |
| `GET /hrms/announcements` | List, pinned first; query `state`, `category`, `q`, `page`, `limit`. The reply also carries the counts by state and the categories and priorities for the form |
| `POST /hrms/announcements` | Create; `publish`: `draft` (default), `now` or `later` with `publishAt` |
| `GET /hrms/announcements/:id` | One post, with its audience described and its numbers |
| `PATCH /hrms/announcements/:id` | Edit any field (pin, expiry, comments, acknowledgement, audience, files); an archived post is restored first (409) |
| `DELETE /hrms/announcements/:id` | Delete a draft (409 for any other post: archive it) |
| `POST /hrms/announcements/:id/publish` | Publish now, or at `at` |
| `POST /hrms/announcements/:id/unschedule` | Back to draft |
| `POST /hrms/announcements/:id/archive` | Archive |
| `POST /hrms/announcements/:id/restore` | Restore an archived post |
| `GET /hrms/announcements/:id/tracking` | Who viewed and who acknowledged; query `state`, `q`, `page`, `limit` |
| `POST /hrms/announcements/:id/remind` | Remind the people who have not acknowledged (a live post that asks for acknowledgement; once an hour) |
| `GET /hrms/announcements/:id/comments` | Every comment |
| `DELETE /hrms/announcements/:id/comments/:commentId` | Delete any comment |
| `GET /hrms/events` | List; query `state`, `q`, `page`, `limit` |
| `POST /hrms/events` | Create; `publish` as for posts |
| `GET /hrms/events/:id` | One event, with its audience and its counts |
| `PATCH /hrms/events/:id` | Edit |
| `DELETE /hrms/events/:id` | Delete a draft (409 for any other event: cancel or archive it) |
| `POST /hrms/events/:id/publish` | Publish now, or at `at` |
| `POST /hrms/events/:id/unschedule` | Back to draft |
| `POST /hrms/events/:id/cancel` | Cancel with an optional `reason`; invitees are told |
| `POST /hrms/events/:id/archive` | Archive |
| `POST /hrms/events/:id/restore` | Restore |
| `GET /hrms/events/:id/invitees` | Invitees with their answers; query `response`, `attended`, `q`, `page`, `limit` |
| `PUT /hrms/events/:id/attendance` | Mark attendance: `{ marks: [{ userId, attended: true/false/null }] }` |
| `POST /hrms/events/:id/photos` | Add photographs: `{ fileIds }` |
| `DELETE /hrms/events/:id/photos/:fileId` | Remove one |

Employees (`hrms.self`, every role except the partner logins):

| Method and path | What it does |
|---|---|
| `GET /hrms/my/updates` | The feed of published posts addressed to the person, pinned first; query `category`, `q`, `only` (`unread` or `ack`), `page`, `limit` |
| `GET /hrms/my/updates/:id` | One post; records the view |
| `POST /hrms/my/updates/:id/acknowledge` | Acknowledge (recorded once; 400 when the post does not ask for it) |
| `GET /hrms/my/updates/:id/comments` | The comments |
| `POST /hrms/my/updates/:id/comments` | Comment `{ text }` (403 when comments are off) |
| `DELETE /hrms/my/updates/:id/comments/:commentId` | Delete one's own comment |
| `GET /hrms/my/events` | Published events addressed to the person; query `state` (`upcoming`, `past`, `all`), `response`, `page`, `limit` |
| `GET /hrms/my/events/:id` | One event with the person's answer |
| `PUT /hrms/my/events/:id/rsvp` | Answer `{ response, note }` |

An employee never sees a draft, a scheduled, an archived or an expired post, or a post or an event addressed to someone else (404, not 403, so the id gives nothing away). Another company's ids answer 404 as everywhere.

## Permissions

| Permission | Who | Notes |
|---|---|---|
| `hrms.manage` | HR and the Super Admin only | In `ROLE_ONLY`: a personal grant, or a company role that does not work like HR, is dropped. A company role that works like HR (`worksLike: 'hr'`) carries it. The Roles screen shows it as "HR and Super Admin only". |
| `hrms.self` | Every role except the partner role (`trade_partner`) | Given to every role by the upgrade and to every new company's roles. |

The permission version went from 17 to 18: the upgrade (`upgradeTenantRoles`) gives the Super Admin every permission, the built-in HR role `hrms.manage`, and every other role except the Super Admin and the partner role `hrms.self`. It runs once per company.

## Settings

H1 has no company settings of its own; it follows the existing ones. What it relies on:
- **Plan:** the `attendance` feature (HR). A plan without it gets 402 on every `/hrms` path.
- **Time zone:** days (expiry, audit filters, the overview's today) are India time, like HR. A date-time sent without a zone (`2027-01-05T10:00`, or a bare day) is read as India time, not as the zone the server runs in; one with a zone (`Z`, `+05:30`) is taken as written.
- **Notifications:** each is an in-app notification, delivered to the person's open pages over the socket and as a web push when they have registered a device (the existing push hook). Types and the pages they open:

| Type | Sent when | Link |
|---|---|---|
| `hrms.announcement` | A post is published, or its audience is widened (to the people added) | `/hrms/updates?post=<id>` |
| `hrms.announcement.reminder` | HR presses Remind them | `/hrms/updates?post=<id>` |
| `hrms.event.invite` | An event is published, or its audience is widened (to the people added) | `/hrms/events?event=<id>` |
| `hrms.event.update` | The start, the end or the place of a published event changes (told: invitees who have not declined) | `/hrms/events?event=<id>` |
| `hrms.event.cancel` | An event is cancelled | `/hrms/events?event=<id>` |
| `hrms.event.reminder` | A reminder before the start is due | `/hrms/events?event=<id>` |

A notification may carry `priority` (`important` or `urgent`); the model got an optional field for it.
- **Limits** (`catalog.js`): title 150 characters, body 8000, 10 files per post, 60 photographs per event, 3 reminders per event (5 minutes to 14 days before), comments 1000 characters and 50 per person per post, scheduling up to 366 days ahead, a reminder to non-acknowledgers once an hour.
- **Indexes:** the audit log got `{ tenantId, action, createdAt }` for the history; receipts and responses are unique per person and post or event.

## Demo seed

The demo company gets a few posts and events written by HR in every state (live, pinned, scheduled, draft, archived; upcoming and past with attendance marked), so the pages are not empty. A real company starts with none. The seed skips a company that already has any.

## Known limits

- **No email, no SMS, no WhatsApp.** Announcements and events notify in the app and by web push only. When Remind them or a publish reaches someone with no device registered, they see it on opening the app; the reply says what was done (`channels: { app: n }`) and never claims a mail went out.
- **The audience is live.** It is worked out when read, so a person who joins later sees a post addressed to everyone, and a person who leaves the audience (a branch change) stops seeing it. "Chosen branches" means the person's home branch.
- **A view is recorded by reading.** Opening the post (the detail request) counts as viewed; the feed alone does not. There is no read-time tracking.
- **Comments do not notify.** Nobody is told of a new comment; HR reads them on the post.
- **No manual event nudge.** Event reminders go out on the schedule only; there is no "remind the people who have not answered" button for events (a post has one).
- **Attendance counts and later changes.** An event's attending count includes people whose login has since been disabled; the invitee list shows them.
- **A custom role that works like HR** does not get `hrms.manage` from the upgrade (the upgrade only gives the built-in HR role it). The Super Admin ticks it in Roles and features; a role created after the upgrade with `worksLike: 'hr'` inherits it.
- **One time zone.** Expiry days and the audit filters are India time.
- **Confidential files** are guarded in the files layer for the purpose prefix `hr.` only (the areas that upload them, and how each is declared, are in "Hardening: File links by id" below).
- **The later phases** (feedback and complaints, employee documents, assets, exit, settlement, reports, policies and access) are written up in their own sections below, each with its own known limits.

---

# Phase H2: feedback, complaints and grievances

An employee sends a suggestion, a feedback note or a complaint (optionally confidential, optionally with pictures or papers) and follows it to the end. HR and the Super Admin work the tickets the visibility rule below lets them see. Nobody else sees any ticket: not the manager, not the branch admin, not Finance, not a partner login. Code: `backend/src/modules/hrms/grievance*.js` (`-catalog`, `-models`, `-access`, `-validators`, `-shape`, `-notify`, `-settings`, `-routes`, `-seed`, `-backup`, and `grievance.js` the service). Tests: `backend/tests/hrms-grievance.test.js` (34 tests) and `backend/tests/hrms-grievance-review.test.js` (the adversarial review: what got through the first build and must stay refused), plus the rows of the route table in `hrms-access.test.js`.

## The ticket

Model `Grievance` (`grievance-models.js`, no soft delete: a ticket is closed, never deleted). The id is `GRV-<year, India time>-<0001>` per company and year, taken from an atomic counter (`Counter` key `grievance:<year>`), so ten tickets sent at once get ten different numbers.

| What | Values |
|---|---|
| `kind` | `feedback` or `complaint`, worked out from the category (never chosen) |
| `category` (9) | General feedback, Improvement suggestion, Workplace complaint, Salary concern, Management concern, Harassment, IT or infrastructure, Leave or attendance, Confidential grievance. Management concern, Harassment and Confidential grievance are confidential (`sensitive`) |
| `concerns` | Who it is about: `none`, `hr` (about HR) or `super_admin` (about the Super Admin). Chosen by the sender. Any value other than `none` makes the ticket confidential |
| `priority` | `low`, `medium`, `high`, `urgent`; `medium` when sent, set by an officer at triage. The sender never sees it |
| `status` | `submitted`, `in_review`, `waiting_employee`, `resolved`, `acknowledged`, `closed`, plus `reopen_requested` and `reopened`. The employee reads gentler labels (`employeeLabel`) |
| `thread` | Messages. A `reply` is read by the employee; a `note` is internal and never leaves HR |
| `fileIds` | Up to 5 files (pictures, PDF, text, Word) of purpose `hr.grievance`: confidential files (see the H0 guard) |

Limits (`grievance-catalog.js`, `LIMITS`): subject 150 characters, description 5000, a message 3000, a resolution 3000, a reason 500, a reopen reason 1000, 300 messages per ticket, 5 reopen requests, 10 tickets per person per hour, 5000 rows in an export.

## Who sees which ticket (one rule, `grievance-access.js`)

Every read and every write of a ticket goes through the same list of clauses (`officerClauses`): `officerMaySee` tests one ticket against it, `officerFilter` turns it into the database filter for lists, counts, the overview and the export, and `officersWhoSee` picks the people a notification goes to. A list, a count, a notification and a single read therefore cannot disagree.

| The ticket | Who sees it (as an officer) |
|---|---|
| Ordinary (not confidential, `concerns` none) | HR and the Super Admin |
| Confidential category (`concerns` none) | The Super Admin, and the HR officer the Super Admin gave it to. No other HR user |
| About HR (`concerns` = `hr`) | The Super Admin and the escalation contact. No HR user otherwise, even a Super Admin-assigned one |
| About the Super Admin (`concerns` = `super_admin`) | HR and the escalation contact. No Super Admin otherwise |
| The sender's own ticket | Never in their officer view: nobody works, decides or reopens their own complaint. They read it through `/hrms/my/feedback` |
| Anyone else (manager, branch admin, Finance, other roles, partner logins, another company) | Nothing: no `hrms.manage`, so 403 on the HR routes; a ticket an officer may not see answers 404, exactly like one that does not exist |

The escalation contact is an HR officer or Super Admin the Super Admin names (setting `hrms.grievance`, field `escalationUserId`). The contact must hold `hrms.manage` because every officer route needs it. Only the Super Admin sets it; the HR role is refused. While none is set, a ticket about the Super Admin is still seen by HR, and one about HR only by the Super Admin; the settings page says that a contact is not yet named (`needsAttention`).

A confidential category ticket is given to an officer only by the Super Admin (`mayAssign`); a ticket can only be given to someone who may see that very ticket (400 "Choose someone who may handle this ticket" otherwise). In a list, a confidential ticket shows neither its subject nor its sender; both appear only when it is opened, and opening is audited. The list search matches the ticket id, and the subject only of ordinary tickets.

What the employee never gets, on any route: the priority, who is handling it (only the officer's name and the label the officer wrote under), internal notes, any officer's id, whether the ticket is confidential, who else may see it.

## The life of a ticket

```
submitted -> in_review -> waiting_employee <-> in_review -> resolved -> acknowledged -> closed
                                                              |                          ^
                                         reopen_requested <---+---- (from closed too)    |
                                                |  \--- decide: approve -> reopened -> in_review | waiting_employee | resolved | closed
                                                \--- decide: refuse -> back to resolved or closed (with a reason the employee reads)
```

`TRANSITIONS` in `grievance-catalog.js` is the one table. A move the table does not allow is 409 and names where the ticket can go; each change is one atomic update that names the status it expects (`findOneAndUpdate` with `status` in the filter), so two officers acting at once cannot both win.

| Route | Moves |
|---|---|
| `POST .../status` | `submitted` to `in_review`; `in_review` and `reopened` to `waiting_employee`; `waiting_employee` back to `in_review`. Other targets are refused with the route that makes them (400) |
| `POST .../resolve` | `in_review`, `waiting_employee`, `reopened` to `resolved`; the answer (min 5 characters) is saved as the resolution and as a thread reply the employee reads |
| `POST .../close` | Any open status to `closed`, with a reason (min 3 characters) the employee reads |
| employee `POST .../acknowledge` | `resolved` to `acknowledged` and on to `closed` in one move (two timeline steps) |
| employee `POST .../reopen-request` | `resolved` or `closed` to `reopen_requested`, with a reason |
| `POST .../reopen/decide` | `{ decision: 'approve' }` to `reopened`; `{ decision: 'refuse', reason }` back to where the ticket was before the request |

Triage (`PATCH`), assigning and internal notes do not move the status. An officer's reply on a `submitted` ticket moves it to `in_review` (and with `waitForEmployee: true` on to `waiting_employee`); an employee's reply on a `waiting_employee` ticket moves it back to `in_review`.

## Endpoints (`/api/v1`)

Employees (`hrms.self`, every employee; a partner login is refused):

| Method and path | What it does |
|---|---|
| `GET /hrms/my/feedback` | The person's own tickets (`status`, `page`, `limit`), with the form's options: the 9 categories, the 3 "who is it about" answers, the limits |
| `POST /hrms/my/feedback` | Send `{ category, subject, description, concerns?, fileIds? }`: 201. Rate limited: the 11th ticket in an hour is 429 `TOO_MANY` with `details.nextAt`. A refused form (422 or 400) does not use up one of the ten |
| `GET /hrms/my/feedback/:id` | One own ticket: the steps, the replies, the resolution, what they may do now (`canReply`, `canAcknowledge`, `canRequestReopen`). Another person's ticket is 404 |
| `POST /hrms/my/feedback/:id/reply` | Answer `{ text }` while the ticket is open to answers |
| `POST /hrms/my/feedback/:id/acknowledge` | Accept the answer; closes the ticket |
| `POST /hrms/my/feedback/:id/reopen-request` | `{ reason }`: ask HR to reopen a resolved or closed ticket |
| `GET /hrms/my/feedback/:id/files/:fileId` | An attachment, through `openConfidentialFile`: a link that works for five minutes, never cached |

HR and the Super Admin (`hrms.manage`; each answers only for tickets the rule above allows, else 404):

| Method and path | What it does |
|---|---|
| `GET /hrms/grievances` | The inbox: query `status`, `category`, `priority`, `kind`, `assignedTo` (`me`, `none` or a user id), `q`, `sort` (`newest`, `oldest`, `activity`, `priority`), `page`, `limit`. Returns the items, `counts` (total, open, unassigned, assigned to me, urgent, reopen requests, by status) and the filter options. Counts and totals follow the same rule: they never include a hidden ticket |
| `GET /hrms/grievances/export` | The same filters as a CSV (no names, no text): ticket id, kind, category, confidential yes/no, priority, status, dates, assigned officer. Audited (`hrms.grievance.export`: who and which filters, not how many) before it is given; at most 5000 rows |
| `GET /hrms/grievances/settings` | The escalation contact, whether the caller may edit it, whether it needs attention, and (for the Super Admin only) the people who may be named |
| `PUT /hrms/grievances/settings` | `{ escalationUserId }` (an id, or `null` to clear). Super Admin only; the person must be an active HR officer or Super Admin |
| `GET /hrms/grievances/:id` | The whole ticket, with the people named, the internal notes and what the caller may do next. **Audited before it is answered** (`hrms.grievance.view`): if the entry cannot be written, the ticket is not shown (503 `AUDIT_UNAVAILABLE`) |
| `PATCH /hrms/grievances/:id` | Triage `{ priority }` (409 on a closed ticket) |
| `POST /hrms/grievances/:id/assign` | `{ userId }` or `{ userId: null }` to unassign |
| `POST /hrms/grievances/:id/status` | `{ to: 'in_review' \| 'waiting_employee' }` |
| `POST /hrms/grievances/:id/reply` | `{ text, waitForEmployee? }`: a message the employee reads |
| `POST /hrms/grievances/:id/note` | `{ text }`: an internal note, never shown to the employee |
| `POST /hrms/grievances/:id/resolve` | `{ resolution }` |
| `POST /hrms/grievances/:id/close` | `{ reason }` |
| `POST /hrms/grievances/:id/reopen/decide` | `{ decision: 'approve' \| 'refuse', reason? }` (a refusal needs a reason) |
| `GET /hrms/grievances/:id/files/:fileId` | An attachment, audited (`hrms.grievance.file`), five-minute link |

Validation errors from the request shape are 422 (the app-wide rule); a rule of the ticket (a move that is not allowed, a closed ticket, someone who may not handle it) is 409 or 400 with a plain sentence. The `/hrms/grievances/settings` path was chosen over `/hrms/settings` so that it cannot collide with another phase's settings.

## Notifications

In the app and as a web push on devices that registered one. **Nothing is emailed**, and the answers of the routes say so (`channels: { app: n }`, and a note) rather than claim a mail went out.

| Type | Sent when | To | Link |
|---|---|---|---|
| `hrms.grievance.new` | A ticket is sent | Every officer who may see it (not the sender) | `/hrms/grievances?ticket=<id>` |
| `hrms.grievance.activity` | The employee replied, acknowledged, or asked to reopen | The assignee when there is one who may see it, else every officer who may | same |
| `hrms.grievance.assigned` | A ticket is given to an officer (not to oneself) | That officer | same |
| `hrms.grievance.reply` | An officer replied | The employee | `/hrms/feedback?ticket=<id>` |
| `hrms.grievance.status` | The status changed (in review, waiting for the employee) | The employee | same |
| `hrms.grievance.resolved` | The ticket was resolved | The employee | same |
| `hrms.grievance.closed` | HR closed it, with a reason | The employee | same |
| `hrms.grievance.reopen` | A reopening was approved or refused | The employee | same |

A notification never holds a word of the ticket: a confidential ticket says only "A confidential ticket needs attention" and the ticket id; an ordinary one carries the ticket id and (for new tickets) the category; the employee is told that something happened, never what was written. A test sweeps every notification and audit entry for the markers of the ticket texts.

## Audit

Actions `hrms.grievance.<submit, view, triage, assign, status, reply, note, resolve, close, reopen.request, reopen.decide, acknowledge, export, file, settings>`, entity `Grievance`. An entry carries the ticket id, the action and the change (a status or priority from and to), never the subject, the description or a message. What an employee does on their own ticket is recorded without the person (the ticket itself says who sent it): the actor is "An employee" and the address is not kept.

A ticket's audit rows are themselves under the visibility rule: the HR audit history (`/hrms/audit`), the overview's recent actions, `/audit-logs`, the dashboard's activity widget and the staff report's history leave out rows about tickets the caller may not see (`auditHidden`; and `entity != 'Grievance'` in the three older readers, which sit outside this module: `admin.service.js` `auditList`, `dashboard.service.js`, `staffreport/service.js`, one line each). Reads, exports and file openings are written before the answer is given and refuse it when they cannot be written. Every answer that gives the whole ticket counts as a read, also when it changes nothing (`PATCH` with the priority it has, `assign` to whoever has it): it records `hrms.grievance.view` first like opening the ticket does. An export entry says who exported and with which filters, never how many tickets: a number counts what the exporter may read, and the others who read the history may not read the same ones. If more tickets are hidden from a reader than the history can name (`LIMITS.hiddenIds`), it shows no trace of any ticket rather than the ones past the list.

### Readers outside the module (found in the adversarial review, `tests/hrms-grievance-review.test.js`)

- **Backups.** A backup (`GET /backup/download`, for anyone who manages the settings, who need not be HR) is a copy of every table, so it was a way round the rule: it held every ticket in full, the files of complaints, and the traces. A module may now narrow what a backup holds of a model: `backupFilters: { Model: async (ctx) => filter }` in its module object (`modules/index.js`), ANDed to the backup's own filter (`backup/service.js`). `grievance-backup.js` cuts the backup of a person down to the tickets that person may read as an officer (none for someone who is not HR or the Super Admin; for the Super Admin, not the tickets about the Super Admin), the complaint files and the audit rows of those tickets only, and leaves out every `hrms.grievance.*` notification and the `grievance-rate:` counters (they say who sent a ticket, and when). A backup therefore does not hold every ticket: it holds the ones its downloader may read.
- **The live channel.** What changes on a ticket is pushed to open pages (`changed`, entity `hrms`) of the sender and the officers who may see the ticket (`refresh` in `grievance-notify.js`), never to the whole company: a company-wide event told every connected employee, at that second, that somebody had sent or worked a complaint.
- **Dates the sender reads.** `updatedAt` of the sender's views is the last activity (`lastActivityAt`), because the stored `updatedAt` moves with every internal note, priority and assignment, which the sender must not see happen.

## Settings

`hrms.grievance` in the company settings: `{ escalationUserId }`. No other company setting; the limits are code (`LIMITS`). The plan feature is `attendance`, as for the rest of the HRMS.

## Demo seed

The demo company gets six sample tickets, all flagged `sample: true` (an ordinary suggestion closed after acknowledgement; an IT issue assigned and waiting for the employee; a new leave query; a workplace complaint in review with a reply and an internal note; a harassment ticket the Super Admin gave to HR; and one about HR, handled by the Super Admin). They are made through the same service calls as a real ticket, so the numbers, the timeline and the notifications are real. A real company starts with none; the seed skips a company that already has any ticket, so running it twice adds nothing. It needs the demo HR user (`hr@demo.local`).

## Known limits

- **Ticket numbers are in sequence**, so an officer who sees tickets 1, 2 and 4 can infer that a ticket 3 exists that they may not see. It tells nothing else (no subject, no sender, no category); a random id would remove this and was not worth losing readable numbers.
- **The employee cannot attach files to a reply** or to a reopen request, and an officer reply carries no files. Attachments are added only when the ticket is sent.
- **No automatic closing.** A resolved ticket the employee never acknowledges stays resolved until HR closes it.
- **A reopening may be asked for only on a resolved or closed ticket.**
- **The escalation contact must hold `hrms.manage`** (HR or the Super Admin): an ordinary employee cannot be named, because every officer route is a manage route.
- **The rate limit keeps a counter per person and hour** (`Counter`, key `grievance-rate:<user>:<hour>`); old counters are not swept.
- **The pages are not built yet.** The links in the notifications (`/hrms/grievances?ticket=` and `/hrms/feedback?ticket=`) name the pages the frontend phase is to provide.

# Phase H3: employee documents, letter templates, payslip files and the employee directory

Backend only so far (the pages come with the frontend phase). Everything here is `hrms.manage`: HR and the Super Admin. An ordinary employee, Finance (`payroll.manage` gives nothing here), a branch admin, a vendor, distributor or dealer login and another company get 403 or 404 on every route, and the four new models are closed to partner logins. An employee has no document page: they are told in the app when a document is ready and ask HR for the copy.

| Part | Files in `backend/src/modules/hrms/` |
|---|---|
| Catalogue of types, placeholders, limits | `documents-catalog.js` |
| Models (`EmployeeDocument`, `DocumentTemplate`, `DocumentAccessLog`, `DocumentCounter`) | `documents-models.js` |
| Letter text: placeholders, rendering, the standard drafts | `documents-templates.js` |
| Company settings (`hrms.letters`), reference numbers | `documents-settings.js` |
| PDF drawing (letterhead, letters, page numbers, DRAFT watermark) | `documents-pdf.js` |
| The documents service (vault, letters, scans, approval, release, revoke) | `documents.js` |
| Template service | `templates.js` |
| Payslip files | `payslips.js`, `payslips-pdf.js` |
| Employee directory | `directory.js` |
| Request shapes and routes | `documents-validators.js`, `documents-routes.js` |
| Tests | `backend/tests/hrms-documents.test.js` (and the route rows in `hrms-access.test.js`) |

## Document types

Offer letter, appointment letter, non-disclosure agreement, employment agreement, salary revision letter, relieving letter and experience certificate are made from **approved templates**. Personal verification documents, performance documents, received resignation letters, signed copies of any letter and "other" are **filed as scans** (PDF, JPEG, PNG or WebP, up to 10 MB). **Payslips** are made from a finalised payroll month. The **full and final statement** is stored by the exit phase through the service below. The company chooses which types it requires of every employee (`requiredTypes`; the default is offer letter, appointment letter, NDA, employment agreement and personal verification).

## Templates

- A template is plain text with `{{placeholders}}`; `## Heading` lines and `- ` bullets are the only layout. HTML is text, never markup.
- The whitelist is strict: `employee_name`, `employee_code`, `job_title`, `department`, `branch`, `join_date`, `today`, `company_name`, `signatory_name`, `signatory_title`, `reference_no`, and for the offer, appointment and salary revision letters only `salary_monthly`, `salary_basic`, `salary_hra`, `salary_allowances`. A letter that needs a value of its own (a last working day, an effective date) uses `{{extra.name}}` (lower case letters, digits, underscores) and HR types the value when making the letter. Saving a template with anything else is 422 and names the placeholder (`details.fieldErrors.body`).
- A new template, and every edit of one, is a draft; **another action approves it** (`POST /hrms/templates/:id/approve`, 409 when already approved). An edit keeps the old text in `revisions`. A draft template makes no letter. The values are inserted in one pass, so a value can never be read as a placeholder.
- `POST /hrms/templates/defaults` installs seven plain generic drafts once (the call is idempotent). **They are drafts for the company to have reviewed by its own adviser**; the response says so. Nothing in the product is legal advice.

## Making a letter

`POST /hrms/documents/generate { userId, type, templateId?, extra?, title?, note? }`:
1. The company must have named a signatory (`PUT /hrms/letters/settings`), otherwise 409 `LETTER_SETTINGS_MISSING`. The letterhead is the company's own (legal name, address, phone, email, and the logo and signature images the billing settings hold).
2. Every detail the template uses must exist: a missing joining date, job title, salary or `extra` value is 422 `MISSING_DETAILS` with `details.missing[{key,label}]`. A blank is never printed.
3. The letter is a **draft** with a **reference number** (default `OFR/<year>/0001`, one series per type, taken with one atomic update so two letters made together never share one; a number already used is skipped) and a **watermarked preview** PDF. The merged text and values are kept on the version (`include=data` reads them, audited as `hrms.document.view_data`), the salary figures only where the template may print them.
4. **Approve** (`POST /hrms/documents/:id/approve`): not by the person who made that version (403), except the Super Admin. The clean PDF without the watermark is drawn again from the very text that was previewed and the preview file is dropped.
5. **Release** (`POST .../release { emailEmployee? }`): only an approved document (409 otherwise). The version is frozen and the employee gets `hrms.document.ready` ("A document is ready with HR", no link, no reference number). The reply carries `email: { requested, delivered, status, attached, reason, note }` and says plainly what happened: `not requested`, `mail not configured`, `delivered` or `not delivered`.
6. **Make it again** (`POST .../regenerate`) adds version 2 and puts the document back to draft; version 1 stays and still opens. It only ever makes a draft (the DRAFT watermark; not approved, not released, nobody told), and for a relieving letter or an experience certificate of a person whose exit is open it is held like approve and release (409 `EXIT_NOT_READY` until the exit area would make the letter; see "Hardening: review of the rules left open by reviewers"); with no exit, or a completed or withdrawn one, it is open (`tests/hrms-documents-regenerate-gate.test.js`). **Revoke** (`POST .../revoke { reason }`) keeps the record and every version and stops further changes; a revoked document does not count as present.

Two people acting on the same document at once: the second gets 409 (every change is one atomic update against the version it read).

## Filed papers

Upload the file first (`POST /files`, purpose exactly `hr.doc`), then `POST /hrms/documents { userId, type, title, fileId, validUntil?, note? }`. The file must be the caller's own, not on any record yet, a PDF or picture whose first bytes really are one, and it is claimed with one atomic update so it cannot be attached twice. A filed paper is `approved` straight away (HR is the one who filed it). `POST /hrms/documents/:id/versions { fileId }` adds a newer scan. `validUntil` is a real day; `expiry` is `valid`, `expiring` (within `expiryWarnDays`, default 30) or `expired`, and the vault and the list filter on it.

## Payslip files

`POST /hrms/payslips/generate { month }` makes one PDF per employee **only from a finalised payroll month** (409 otherwise, 400 for a month that has not started). Every figure is read from the stored payslip snapshot, nothing is recalculated and payroll is never touched: basic salary, HRA, other allowances (or the monthly salary), overtime, bonuses and reimbursements, gross earnings; provident fund, ESI, professional tax and TDS; the approved cuts, advances, recoveries and deductions; total deductions and net salary; the bank name with the account masked. A subtotal is printed only when the lines add up to what payroll stored. **The payment date is not printed, because payroll records none** (`paymentDateOf` reads an optional `paidOn` if one is ever added). The call is idempotent per employee and month: a hash of what is printed decides, an unchanged snapshot makes nothing, a changed one (the month was reopened, adjusted and finalised again) adds a version to that person only, and a revoked payslip is put back by making it again. `GET /hrms/payslips?month=` lists each employee's state (`none`, `current`, `outdated`, `revoked`), with no amounts.

## Opening a document

`GET /hrms/documents/:id/open?version=&mode=view|download` is the only way to the PDF. The audit entry (`hrms.document.open` or `.download`) is written first and the document's own access log second; if either cannot be written nothing is handed out (503). The link lasts five minutes and the answer is `Cache-Control: private, no-store`. `GET /files/:id` and the long link refuse the file (403). `GET /hrms/documents/:id/access-log` lists who looked, with the version, the time and the address. Lists and details carry metadata only, never a file id, a link or a salary.

## The employee directory

`GET /hrms/employees` lists the people of the company (never a partner login) with branch, employee code, department, joining date and how complete their papers are (`documentCount`, `missing`, `expiredCount`); filters `status`, `branchId`, `department`, `q`. It carries **no salary, bank or tax number**. `GET /hrms/employees/:id?include=pay` adds the salary structure and the bank with the account masked; that look is written to the audit log first (`hrms.employee.view`) and refused with 503 if it cannot be. `PATCH /hrms/employees/:id/profile` changes the employee code (one person each in the company, compared without regard to case: 409), department, joining date and date of birth (real days only), and audits before and after. `GET /hrms/documents/missing` lists who lacks which required paper.

## Endpoints (`/api/v1`, all `hrms.manage`)

| Method and path | What it does |
|---|---|
| `GET /hrms/documents` | The documents of the company: filters `userId`, `type`, `status`, `source`, `expiry`, `q`; counts per status |
| `GET /hrms/documents/missing` | Who lacks which required document (paged; `type`, `q`, `branchId`) |
| `POST /hrms/documents/generate` | A draft letter from an approved template |
| `POST /hrms/documents` | File a scanned paper |
| `GET /hrms/documents/:id` | One document with its versions (`include=data` reads the merged text, audited) |
| `PATCH /hrms/documents/:id` | Title, and a filed paper's last day |
| `POST /hrms/documents/:id/regenerate` | Make the letter again: a new version, back to draft |
| `POST /hrms/documents/:id/versions` | A new scan of a filed paper |
| `POST /hrms/documents/:id/approve` | Approve the draft (not by its maker unless Super Admin) |
| `POST /hrms/documents/:id/release` | Release an approved document; `emailEmployee` asks for a mail |
| `POST /hrms/documents/:id/revoke` | Revoke with a reason |
| `GET /hrms/documents/:id/open` | A five-minute link to a version, audited |
| `GET /hrms/documents/:id/access-log` | Who opened which version and when |
| `GET /hrms/templates`, `POST /hrms/templates` | List, create |
| `POST /hrms/templates/defaults` | Install the seven standard drafts (idempotent) |
| `GET /hrms/templates/:id`, `PATCH /hrms/templates/:id` | One, edit (a new version, back to draft) |
| `POST /hrms/templates/:id/approve` | Approve a draft template |
| `GET /hrms/letters/settings`, `PUT /hrms/letters/settings` | Signatory, reference formats, required types, expiry warning days |
| `POST /hrms/payslips/generate` | Make the payslip PDFs of a finalised month |
| `GET /hrms/payslips?month=` | The state of each employee's payslip file |
| `GET /hrms/employees` | The employee directory |
| `GET /hrms/employees/:id` | One employee (`include=pay` is audited) |
| `PATCH /hrms/employees/:id/profile` | Employee code, department, joining date, date of birth |
| `GET /hrms/employees/:id/documents` | The vault: every document, what is required, what is missing, what has expired |

## Settings

`hrms.letters` in the company settings: `{ signatoryName, signatoryTitle, placeSignature, referenceFormats, requiredTypes, expiryWarnDays }`, read and written through `/hrms/letters/settings` only. A reference format uses letters, digits and `/ - _ .` plus the tokens `{year}`, `{yy}` and exactly one `{seq}` or `{seq:n}` (zero padded to n digits); `''` puts the standard format back. A changed format affects the next letter only. `GET /hrms/letters/settings` also returns `signatureAvailable`, the tokens and an example of each type's next number.

## Audit and notifications

Audit (entities `EmployeeDocument`, `DocumentTemplate`, `HrProfile`, `User` for the pay look, `PayrollRun` for payslip files): `hrms.document.<generate, approve, release, revoke, upload, version, update, open, download, view_data, access_log>`, `hrms.template.<create, update, approve, defaults>`, `hrms.letters.settings`, `hrms.payslip.generate`, `hrms.employee.<view, update>`. Notification type `hrms.document.ready` (in the app only; no link).

## Services for other areas

The exit phase and any later phase use these functions instead of writing to the models. Each takes the request context (`ctx`, from `buildContext`) and runs inside the tenant; **none of them checks a permission, the caller's own route does** (`hrms.manage` for HR routes). Import from `modules/hrms/documents.js`.

| Function | Use |
|---|---|
| `allocateReference(ctx, type)` | The next reference number of a type's series (`FNF/2027/0001`), atomic; 400 for a type without a series. Print it on the PDF, then pass it to `saveGeneratedPdf` as `referenceNo` |
| `saveGeneratedPdf(ctx, { userId, type, title, buffer, source?, status?, referenceNo?, documentId?, note?, period? })` | Store a PDF you made as a document of the employee's vault. `status` is `draft` (default) or `approved`; `source` is `generated` or `payslip`. With `documentId` it adds a version to a document of yours. Refuses a buffer that is not a PDF (400), another person's or a revoked document, a stranger (404) and a duplicate number or payslip month (409) |
| `generateForEmployee(ctx, { userId, type, templateId?, extra?, title?, note? })` | A draft letter from an approved template, exactly as the route does |
| `regenerate(ctx, id, { templateId?, extra?, note? })` | Make a letter again: a new version, back to draft |
| `approve(ctx, id)`, `release(ctx, id, { emailEmployee? })`, `revoke(ctx, id, { reason })` | The same transitions as the routes, with the same rules (a maker cannot approve their own, unless Super Admin) |
| `openVersion(ctx, id, { version?, mode? })` | The audited five-minute link |
| `vault(ctx, userId)`, `documentFacts(ctx, userIds)`, `expiryOf(validUntil, today?, warnDays?)` | What an employee has, what is missing, and whether a last day has passed |

An exit phase makes its statement draft with `allocateReference` + `saveGeneratedPdf({ type: 'fnf_statement', ... })`, approves it through its own approval (or leaves it draft for `approve`), and releases it with `release`.

## Known limits

- **Email carries the PDF (changed in the hardening pass, below).** The mailer now attaches PDF files, and a release with `emailEmployee` sends the released PDF as an attachment. The reply says `delivered` with `attached: true`, `mail not configured`, or `not delivered` with the reason; it never claims a send that did not happen.
- **PDFs use the built-in Helvetica font**, which prints Latin letters only. The rupee sign is printed as "Rs."; other letters (Tamil, Hindi, and so on) in a letter or in an employee's name are refused with a message naming the problem (a free-text label on a payslip prints "?" and the version note counts them). A Unicode font file would lift this.
- **No payment date on a payslip**, because payroll does not record one.
- **The standard templates are generic drafts** and must be reviewed by the company's adviser before approval.
- **The letterhead is read when the letter is approved**, not frozen when the draft was made.
- **Employee codes** are unique by a check before the write, taken under a short company lock (`withLock`, a row of `DocumentCounter`), so two requests for the same code at the same moment cannot both pass. The payroll screen (`PUT /payroll/employees/:id`) takes the same check under the same lock (`employee-code.js`, changed in the hardening pass below).
- A payslip batch is made one employee after another; a very large company will wait for the call.
- A template cannot be deleted or retired yet; an old one is left as it is.
- There is no demo seed for documents yet.
- **A paper about the approver or the releaser** is approved and released by the Super Admin only (the person it is about does not decide it; another HR person does): see "Hardening: rules left open by reviewers" below. The HR person may still MAKE a paper about themselves when another HR person does it; the rule is on deciding.
- **Any employee can upload a file with a purpose starting `hr.`** (the complaint form needs it), so storage can be filled with files nobody can attach; only HR can attach a `hr.doc` one, and only the uploader's own.
- **The payroll tables are in a backup only for payroll and HR** (changed in the hardening pass, below): `HrProfile`, `Payslip`, `PayrollRun`, `Advance` and `PayAdjustment` come out empty for anyone who holds neither `payroll.manage` nor `hrms.manage`. The tables of this phase are held back as below.

## Review of phase H3 (adversarial pass)

What was tried and what changed. The tests are `backend/tests/hrms-documents-review.test.js`.

- **Backups.** `GET /backup/download` (anyone who manages the settings) copied every table, so a person who is not HR read the whole vault (titles, reference numbers, the reason a paper was revoked, the letter templates, who opened which paper and from which address) and the traces and notices of it. `documents-backup.js` now empties `EmployeeDocument`, `DocumentTemplate`, `DocumentAccessLog` and `DocumentCounter`, leaves out the traces (below) and the notices `hrms.document.ready` for a downloader who does not hold `hrms.manage`; it is ANDed to the ticket filters of `grievance-backup.js` (the module's `backupFilters` now comes from `documents-backup.js`). The papers' files were already left out (purpose `hr.`).
- **Audit feeds.** The dashboard's recent activity (shown to every role that sees all branches, Finance too), the audit log viewer (`/audit-logs`, whoever holds `audit.view`) and a person's history in the staff report listed rows such as "Revoked <title> <number>: <reason>", "Viewed the salary and bank details of <name>" and "Changed the HR details of <name> (dob)". `audit-scope.js` (`hrPrivateAuditHidden`) leaves every `hrms.` action out of those three readers unless the caller holds `hrms.manage` (deny by default, so the later areas, exit, settlements and assets, are private from their first entry). The news (`hrms.announcement.*`) and the events (`hrms.event.*`) were let through for a while, because a published post is read by everyone; that showed the title of a draft or scheduled post, of a post for one branch only, and "Ana acknowledged ..." to Finance and to anyone who holds the audit log, and a row cannot say which it is, so they are private too (closing round, item A5: `tests/hrms-audit-news.test.js`); the HR audit history (`GET /hrms/audit`) is where HR and the Super Admin read them.
- **Two at once.** Two letters of one type for one person made at the same moment made two drafts; a partial unique index (`one_draft_letter`: one draft generated letter per person and type) now makes the second a 409, also when a document is made again (`pushVersion`) while another draft exists. The standard templates pressed by two people together were installed twice (14 templates); a unique index per type among the standard ones (`one_default_template`) leaves one set. Two people giving the same employee code (any letter case) at the same moment both succeeded; the check and the write are now one step under a company lock (`withLock`).
- **A letter never prints an old structure.** A person on one monthly salary keeps the basic, HRA and allowances of an earlier structure on the profile; `{{salary_basic}}`, `{{salary_hra}}` and `{{salary_allowances}}` printed them as the person's pay. They are now filled only for a structured salary (`salaryMode`), otherwise the letter is refused naming the missing detail.
- **A search word with a null character** (`q`, `department`) made a 500 (the database refuses such a regular expression); it is 422 now.
- **Tried and held:** an ordinary employee, another employee, Finance, a branch admin, a manager, a custom role, a personal grant, a vendor login and another company on every route (403 or 404, the route table); a body that sets `status`, `source`, `referenceNo`, `createdBy`, `versions`, `approvedBy`, `version`, `isDefault`, `type` or `tenantId` (ignored); filter injection in the query (rejected by the request shapes); a file id reaching `GET /files/:id`, `DELETE /files/:id` or a long link (403); placeholders in values and the whitelist; an unapproved or edited template (no letter); approving or releasing twice at once (one wins, one notice); a very long amplified letter (made in a third of a second).

# Phase H6: company assets

Backend only so far (the pages come with the frontend phase). Everything here is `hrms.manage`: HR and the Super Admin. **An employee has no asset page** and is told nothing about assets: every notice goes to HR. An ordinary employee, Finance (`payroll.manage` gives nothing here), a branch admin, a custom role, a personal grant of `hrms.manage`, a vendor, distributor or dealer login, an end-customer token and another company get 401, 403 or 404 on every route, and the five new models are closed to partner logins.

| Part | Files in `backend/src/modules/hrms/` |
|---|---|
| Catalogue (categories and tag codes, conditions, statuses, outcomes, limits, defaults, the standard terms, the clearance groups) | `assets-catalog.js` |
| Models (`Asset`, `AssetAssignment`, `AssetRepair`, `AssetAudit`, `AssetEvent`) | `assets-models.js` |
| Company settings (`hrms.assets`) | `assets-settings.js` |
| Pure arithmetic (days, warranty state, straight-line book value) | `assets-calc.js` |
| Shared pieces (finding records, history plus audit entry, claiming uploaded files, telling HR) and the response shapes | `assets-common.js`, `assets-shape.js` |
| The register, the manual moves, photographs, one employee's assets | `assets.js` |
| Assigning, the handover and return forms, acknowledgment, return, approval | `assets-assign.js`, `assets-pdf.js` |
| Repairs | `assets-repair.js` |
| Physical audits and the reconciliation of one employee | `assets-audits.js` |
| Dashboard, condition, warranty, book value and replacement plan | `assets-reports.js` |
| Warranty alerts (the job) | `assets-jobs.js` |
| Service API for the exit and settlement phases | `assets-api.js` |
| Backup filters | `assets-backup.js` |
| Request shapes, routes, demo seed | `assets-validators.js`, `assets-routes.js`, `assets-seed.js` (`assets-index.js` is the facade `index.js` imports) |
| Tests | `backend/tests/hrms-assets.test.js` and `hrms-assets-review.test.js` (written by the adversarial review, red before each fix), and the route rows in `hrms-access.test.js` |

## The catalogue

Thirteen categories, each with a tag code: laptop `LAP`, desktop `DSK`, mobile `MOB`, ID card `IDC`, access card `ACC`, accessory `ACS` (needs a serial number), SIM card `SIM`, vehicle `VEH`, tool `TOL`, furniture `FUR`, software licence `LIC`, office key `KEY`, testing equipment `TST`. A tag is `AST-<CODE>-<NNN>` (`AST-LAP-001`), taken from an atomic series per company and category, so two requests at once never get the same tag (a retired or failed registration leaves a gap, never a repeat). A serial number is unique in a company (a partial unique index on the serial without spaces, in lower case, and a check that names the asset that has it, 409); a company may have assets with no serial.

Conditions: new, good, fair, poor, damaged. Statuses: **available, assigned, under repair, missing, quarantine, retired**. Return outcomes: available, repair, quarantine, retired, missing.

## The rules

- **Assigning.** One atomic update (`status: 'available'` in its filter), so of several assignments at the same moment exactly one wins and the others get 409. Only an **active employee of the company** can receive an asset (a partner login or another company's person is a 404, a disabled one a 400). A retired asset can never be assigned. An assigned asset leaves its holder only by a recorded return, by a repair, or by being marked missing (the manual moves 409). At most one open assignment and one open repair per asset, also in the database (a partial unique index on `open`). Accessories are a free-text list (up to 20), ticked off at return.
- **The handover form.** A PDF on the company letterhead (the helpers of `documents-pdf.js`): the asset, the employee, the condition and accessories handed over, the terms and two signature lines (employee, HR). It is stored in the employee's vault with `saveGeneratedPdf` (type `other`, title "Asset handover AST-LAP-001", approved, never released to the employee) and opened only through `GET .../handover`, the audited five-minute link. Making it again adds a version. When the form cannot be made (a name with letters the PDF font lacks), the assignment is still recorded and the reply says `handoverForm: { stored: false, reason }` (`reason` is the words of a refusal written for people, such as the letters the font cannot print; any other failure, a database or file error, is logged and the client is told only "The form could not be made"). **The terms are generic wording, not legal advice: the company should have them reviewed by its own adviser** (or write its own in the settings, `handoverTerms`).
- **Acknowledgment.** HR uploads the signed scan (file purpose **`hr.asset`**, the caller's own upload, a PDF or a picture, not on any record; the bytes are checked against the declared type) and sends its id, or records the acknowledgment **without a scan with a note** saying why (audited as "WITHOUT a signed copy"). Once only. The same for the return form (`stage: 'return'`).
- **Returning.** HR records the **inspection** against the handover condition: the condition back (the reply compares: same, better, worse), the accessories given back (the missing ones are worked out from the list handed over, never typed; one that was not on it is refused), the serial number checked (typed or confirmed), damaged parts, a note, and the outcome proposed. A note is required when the asset comes back worse, something is missing or damaged, the serial does not match, or it is reported missing. A damaged asset cannot be proposed for available stock. The return form (PDF) is stored in the vault ("Asset return AST-LAP-001"). The assignment waits as `return_pending` and **another person must approve it: neither the person who recorded it nor the one who is giving the asset back (an HR person can hold an asset) can (403), unless they are the Super Admin.** HR people other than the recorder are told ("A returned asset waits for approval"). Approval moves the asset to the outcome (the approver may change the proposal, **and then must write why**: a note of 5 or more letters, checked on the server, 422 otherwise), sets its condition to the one found, keeps the **last holder** on record, and for `repair` opens a repair request. An asset that is lost has no inspection: the outcome `missing` needs a note and keeps the holder. HR can also send a recorded return back (`reject-return`, with a reason: the assignment is active again); **the inspection as it was recorded stays with the rejection** (`rejections[].inspection`, and its photographs and signed copy open through the asset's audited opener, listed under `files.rejected` of the assignment), so sending a return back never erases what was found. Two approvals at once: one wins.
- **Repairs.** Raise a request (an available, assigned or quarantined asset; the asset goes under repair at once, an assigned one stays on its holder's assignment), start it with the service provider and whether it is a warranty service (`underWarranty` is worked out from the warranty date), record completion with the condition afterwards and the **cost** (rupees in, integer paise stored; optional; an empty value is "not recorded", never zero), or cancel (the asset goes back exactly as it was). A completed repair gives the asset back to its holder, or to available (a quarantined asset that was mended is available). A **temporary replacement** is another available asset given to the person who held the repaired one (one per repair; the reply to completing says when it is still with them). While a repair is open nothing else moves the asset, and no return can be recorded; while a return waits, no repair can be raised.
- **Physical audits.** Start a run for all assets, one branch or one category (retired assets are not counted; up to 5,000 assets in a run, so narrow it by branch or category beyond that). Each asset becomes a line with what the system expects. HR marks each found, missing, in the wrong place or damaged (a note is required for the last two; up to 200 marks in one request, kept atomically, so two people marking at once both keep their marks). **Nothing about an asset changes until the run is closed with `applyMissing`** (assets marked missing become `missing`, an assigned one keeps its holder and its loan is closed as lost) **or `applyFound`** (an asset that was missing and was found is available again). What could not be applied is listed with the reason. **A run is a snapshot, so a result is applied only to an asset that is still as the check found it:** an asset whose status or holder changed since the run began (returned and given to someone else, say) is left alone and listed, and one that was reported missing after the check that found it is not brought back. A closed run is final. A person's own reconciliation (`GET /hrms/assets/reconcile?userId=`) lists what the system says they hold, with the serial numbers to compare, and what they last held that is missing; it is audited.
- **History.** Every state change writes an entry in the asset's history (`AssetEvent`: registered, assigned, acknowledged, return recorded, approved or rejected, repair requested, started, completed or cancelled, moved, condition changed, marked missing, found, retired, audited, edited) **and** an audit entry; the history is read newest first.
- **Book value** is a **straight-line ESTIMATE** for planning (`estimate: true`), never posted to any account: purchase value minus the salvage (a percent of it) spread evenly over the useful life (years of 365 days), from the purchase date to today, never below the salvage. A category with no useful life (an ID card, a SIM) or an asset with no purchase value or date has no estimate, and `reason` says why.
- **Replacement plan.** Every asset in use is checked against four reasons, each row says **why** in words: past its useful life, poor or damaged condition, repaired too many times, repairs that cost more than a share of the purchase value. The thresholds are the company's settings. It suggests; it changes nothing.

## Endpoints (`/api/v1`, all `hrms.manage`)

| Method and path | Purpose |
|---|---|
| `GET /hrms/assets` | The register: filters (`status`, `category`, `condition`, `branchId`, `assigneeId`, `q`, `warranty=expiring\|expired`, `overdue`), sort, paging; the count of every status |
| `POST /hrms/assets` | Register an asset (the tag comes from the series; 409 for a serial already used) |
| `GET /hrms/assets/dashboard` | Counts by status and category, warranty windows, what needs attention (open repairs, returns waiting, overdue returns, handovers not acknowledged, open audits) |
| `GET /hrms/assets/condition-report` | Condition by category |
| `GET /hrms/assets/warranty` | Warranties ending (within `within` days, default the widest window) or ended, soonest first |
| `GET /hrms/assets/book-value` | The estimate for every asset in use, with totals by category |
| `GET /hrms/assets/replacement-plan` | The assets to think of replacing, with reasons (`reason`, `category`, `branchId` filters) |
| `GET /hrms/assets/settings`, `PUT /hrms/assets/settings` | The asset settings |
| `GET /hrms/assets/reconcile?userId=` | What the system says one employee holds |
| `GET /hrms/assets/audits`, `POST /hrms/assets/audits` | Physical audit runs: list, start |
| `GET /hrms/assets/audits/:id` | One run with its lines (`result`, `q`, paging up to 200) |
| `PUT /hrms/assets/audits/:id/lines` | Mark assets (`marks: [{ assetId, result, note? }]`) |
| `POST /hrms/assets/audits/:id/close` | Close; `applyMissing`, `applyFound` |
| `GET /hrms/assets/assignments`, `GET /hrms/assets/assignments/:id` | Assignments (`status`, `userId`, `assetId`, `overdue`, `unacknowledged`, `q`), with counts; one with its files' metadata |
| `POST /hrms/assets/assignments/:id/acknowledge` | `{ stage: 'handover'\|'return', fileId? , note? }` |
| `POST /hrms/assets/assignments/:id/handover?stage=` | Make the form again (a new version); `GET` the same path is the audited opener (`stage=handover\|return`, no-store, five-minute link) |
| `POST /hrms/assets/assignments/:id/return` | Record the return (the inspection) |
| `POST /hrms/assets/assignments/:id/approve-return`, `.../reject-return` | Approve (another person, or the Super Admin) or send back |
| `GET /hrms/assets/repairs`, `GET /hrms/assets/repairs/:id` | Repairs (`status`, `assetId`, `q`) with counts and the total cost of finished ones |
| `POST /hrms/assets/repairs/:id/start`, `.../replacement`, `.../complete`, `.../cancel` | Start (provider), give a temporary replacement, complete (condition, cost), cancel |
| `GET /hrms/assets/:id`, `PATCH /hrms/assets/:id` | One asset with its assignments, repairs and history; edit its details (never its category, status or holder; a retired asset is frozen) |
| `GET /hrms/assets/:id/history` | The movement history, newest first (`type`, paging) |
| `POST /hrms/assets/:id/assign` | Assign (atomic) |
| `POST /hrms/assets/:id/repairs` | Raise a repair request |
| `POST /hrms/assets/:id/status` | A manual move with a note: quarantine, available (found), retired or missing |
| `POST /hrms/assets/:id/photos`, `DELETE /hrms/assets/:id/photos/:fileId` | Photographs (purpose `hr.asset`, pictures only, up to 10) |
| `GET /hrms/assets/:id/files/:fileId` | The audited opener of a photograph or signed scan of this asset (no-store, five-minute link) |
| `GET /hrms/employees/:id/assets` | One employee's assets: held now, missing since, and what they have had |

## Settings, files, notifications and audit

- **Settings** `hrms.assets`: `usefulLifeYears` per category (defaults for laptop 4, desktop 5, mobile 3, accessory 3, vehicle 8, tool 5, furniture 10, testing equipment 5; null puts a category back to its default), `salvagePercent` (5), `warrantyAlertDays` (60, 30, 7; up to five windows of 1 to 365 days), `repairCostPercent` (50), `repeatRepairCount` (3), `handoverTerms` (empty: the standard terms; English letters only). The reply marks what the company set itself (`own`). An asset may carry its own useful life and salvage percent.
- **Files.** The purpose `hr.asset` is confidential through the `hr.` prefix: `GET /files/:id` and `DELETE /files/:id` are 403 for every role, lists carry metadata only (id, name, type, size, never a link), and a file opens only through `GET /hrms/assets/:id/files/:fileId` (audited first, five-minute link, `Cache-Control: no-store`; 404 for a file that is not on this asset). The checks on an attached file: exactly the purpose `hr.asset`, the caller's own upload, not on a record, a picture for photographs, a PDF or picture for a signed scan (its bytes are read), claimed with one atomic update per file so a file is never on two records, and a request that comes up short puts back only the files it took itself (never another request's claim of the same file).
- **Warranty alerts.** A job per company (`hrms.assets`, every hour; it is idempotent, so the hour does not matter) tells HR **once per asset per window**: the window is claimed on the asset (`warrantyNotified`) with one atomic update before anyone is told, a tighter window (7 days after 30) is a new notice, a changed warranty date starts over, a retired asset is never mentioned, and the employee holding it is never told. In-app only; nothing is sent by email or text.
- **Notifications** (to HR, in the app, never to the employee): `hrms.asset.return` ("A returned asset waits for approval", link `/hrms/assets?assignment=<id>`), `hrms.asset.warranty` ("Warranty ending: AST-LAP-001", link `/hrms/assets?asset=<id>`).
- **Audit** (entities `Asset`, `AssetAudit`, `User` for a reconciliation, `Setting`): `hrms.asset.<register, assign, acknowledge, return.record, return.approve, return.reject, repair.request, repair.start, repair.complete, repair.cancel, move, condition, missing, found, retire, audit, edit, file, reconcile>`, `hrms.asset.audit.<start, close>`, `hrms.assets.settings`. Like every `hrms.` action, these rows are left out of the dashboard's activity, the audit log viewer and the staff report for anyone who does not hold `hrms.manage` (`audit-scope.js`, deny by default); HR reads them in `GET /hrms/audit`. A backup holds the five asset tables, the notices `hrms.asset.*` and the tag series (`asset:LAP`…: they say how many assets of each kind were ever registered) only for a downloader who holds `hrms.manage` (`assets-backup.js`).

## Services for other areas

The exit phase and the settlement phase read the assets through `modules/hrms/assets-api.js`. Each function takes the request context (`ctx`) and runs inside the tenant; **none of them checks a permission, the caller's own route does** (`hrms.manage`), and **none of them changes an asset**.

| Export | Use |
|---|---|
| `outstandingForUser(ctx, userId)` | `[{ id, assignmentId, tag, category, categoryLabel, name, since, expectedReturn, status }]`: every asset the employee still holds, `status` `assigned` or `return_pending` (the return is recorded and waits for approval). `id` is the asset's id |
| `unreturnedOrDamagedForUser(ctx, userId)` | `[{ id, assignmentId, tag, category, categoryLabel, name, state, purchaseValuePaise, note }]` with `state` `unreturned` (still on an open assignment with no return recorded), `damaged` (a return recorded or approved as damaged or with damaged parts, on the asset's latest assignment) or `missing` (marked missing with this employee as the last holder, also **after it was retired from the register**, or accessories not given back) |
| `lostForUser(ctx, userId)` | `[{ id, assignmentId, tag, category, categoryLabel, name, note }]`: what the employee LOST (a loan closed as lost whose asset is still missing or was retired since, and that loan is the asset's last one; an asset that was found again is not listed). The exit clearance reads it so that a lost asset keeps its "returned" item pending. No amount |
| `CLEARANCE_GROUPS` | `{ laptop: [laptop, desktop], mobile: [mobile, sim_card], id_card: [id_card, access_card], keys_accessories: [office_key, accessory, vehicle, tool, furniture, software_licence, testing_equipment] }`: how the four asset items of the exit clearance map onto the categories (every category is in exactly one group) |
| `RECOVERY_NOTICE` | The sentence to print beside any figure taken from the above |

**`purchaseValuePaise` is NEVER an automatic recovery amount.** It is there so that people can see what an item is worth. Nothing in the assets area creates a deduction, a recovery or a receivable, and a caller must not turn it into one: any recovery from an employee is decided and approved by people, under the company's policy and the law. Every row of `unreturnedOrDamagedForUser` carries a note that says so.

## Demo seed

`assets-seed.js` (demo company only, skipped once the company has an asset; every row has `sample: true`): eighteen assets made through the same services the routes use, so the history and the audit trail are real: laptops held by three people (one handover acknowledged with a note, one not), a laptop in repair with a spare laptop given as a temporary replacement (the spare's warranty ends within the month), an old laptop repaired three times (it shows in the replacement plan with all four reasons), a phone that went missing, a tool overdue for return, an accessory whose return waits for approval, an office key returned and approved, a testing instrument in quarantine and a retired motorcycle. The vault forms it makes have no sample flag (they are `EmployeeDocument` rows).

## Known limits

- **No pages yet.** The links in the notices (`/hrms/assets?assignment=` and `/hrms/assets?asset=`) name the pages the frontend phase is to provide, and `GET /hrms/overview` does not carry asset counts yet (use `GET /hrms/assets/dashboard`).
- **The handover and return terms are generic wording.** They must be reviewed by the company's adviser, or replaced in the settings.
- **PDFs use the built-in Helvetica font.** A name or employee code with other letters (Tamil, Hindi) is not printed: the assignment is recorded and the reply says the form was not stored; free-text lines (accessories, notes) print "?" for such letters.
- **A move across two records is two writes.** An approval claims the assignment first and then moves the asset; a failure between the two is put back, but a crash between them would leave the asset one step behind its assignment. The same for a return outcome `repair` (the asset goes under repair, then the request is created). The asset's history and audit rows are written after the change, best effort.
- **The warranty job runs every hour, not once a day**, because each window is claimed before it is told; the time of day does not matter and a missed hour is made up.
- **Audit runs hold their lines inside one record**, which is why a run is limited to 5,000 assets.
- **Book value and the replacement plan are estimates** from a straight line and the company's thresholds; they do not read the accounts and post nothing.
- **Notices are in-app only.** Nothing about assets is sent by email, text or WhatsApp.
- **A returned asset's loan can be closed as lost by an audit run** (`applyMissing` on an assigned asset): the assignment becomes `closed` with `closedReason: 'missing'` and the holder stays on record; there is no way to reopen it, mark the asset found instead.
- **The vault forms are plain documents of type "other".** They are in `GET /hrms/employees/:id/documents` and in the vault counts, approved and never released to the employee.

# Phase H4: resignation, notice, exit clearance, handover, exit interview, letters and closing the account

Everything here is **`hrms.manage` only** (HR and the Super Admin). An employee has no exit page and no route: the person whose resignation it is sees nothing and is told nothing. Code: `backend/src/modules/hrms/exit-*.js` (`exit-index.js` is the one facade `index.js` imports), tests `backend/tests/hrms-exit.test.js`.

## The life of a case

`recorded` (HR records the resignation) -> `under_review` (`POST .../review`) -> `approved` (`POST .../approve`, **Super Admin only**, and never the person who recorded or reviewed it unless they are the Super Admin) -> `completed` (`POST .../complete`), or `withdrawn` (a reason is needed). `open` is true until a case is completed or withdrawn, and a **unique partial index allows one open case per person** (two clicks at once: the second is a 409). Every state change is one atomic update on the expected state, so the loser of a race gets 409 and nothing is applied twice. An edit (`PATCH`) of a reviewed case puts it back to `recorded`. The notice period is the company's default (`hrms.exit` setting `noticeDays`, 30 until the company sets its own) unless HR overrides it for one case **with a reason**. Only the Super Admin may waive the notice (`waive-notice`, approved cases only, a strictly earlier last working day that is not in the past, with a reason). Numbers are atomic (`EXIT-<year>-<seq>`, counter `exit:<year>`).

**Nobody works, reads or decides their own exit.** An HR person who is leaving gets 404 on their own case and it is left out of every list, count, the notice list and their own backup; recording your own resignation is 403 unless you are the Super Admin (who may, for the record, and is the only one who may approve it).

## The tracker (twelve steps, computed on every read)

Recorded, HR review, Super Admin approval, notice period confirmed, work handover, department clearance, asset return, exit interview, **full and final settlement**, letters, account deactivation, completed. Nothing is typed in: each step is read from the data. Step 9 stays open with the words "Not set up yet" until the settlement phase registers a provider (below). A provider that errors gives the state `unknown`, **never** "paid".

## The clearance (ten items)

`work_handover`, `customer_handover`, `pending_expense_claims`, `laptop_returned`, `mobile_returned`, `id_card_returned`, `keys_accessories_returned`, `access_revoked`, `financial_clearance`, `exit_interview_done`. Statuses `pending`, `cleared`, `waived`, `not_applicable` (a waiver or "not applicable" needs a reason). How each is satisfied:

- **Handover items** clear themselves when the person holds no open lead, no customer and no open task (`GET /hrms/exits/:id/handover`, audited, counts plus a capped page; `POST .../handover/reassign` moves leads, customers or tasks to an active employee, one `updateMany` filtered on the current holder, the new holder is told once, a move of nothing writes and tells nobody).
- **The four asset items** clear themselves from the asset register (`assets-api.js`, `outstandingForUser`); while the person still holds an asset of the group the item **cannot be cleared by hand**, and "not applicable" is refused with the list of what they hold. The purchase value is never a recovery (`RECOVERY_NOTICE`). **Something LOST** (a loan closed as lost, its asset still missing or retired) is not outstanding but was not returned either, so the item stays **pending** with the loss listed (`lost`, `waivable`) until HR **waives** it with a reason (`PUT .../clearance/:key`, `status: 'waived'`; a waiver covers the assets lost when it was made, a later loss makes the item pending again) or the asset is found (then it clears itself). A waiver is refused while the person still holds something of the group, and when nothing of the group was lost.
- **The exit interview item** clears when the interview is completed; HR may waive it (for instance, the employee declined).
- **Manual items** (expense claims, access revoked, financial clearance) are confirmed by hand, by HR or the Super Admin on the word of the responsible approver set in the settings. **MangoFlo holds no expense-claim or finance-clearance record, so these are manual and say so**; nothing here reads or changes money.

## Letters and closing

- `POST .../letters` (`{ type: 'relieving_letter' | 'experience_certificate', templateId?, note? }`) makes the letter through the H3 service (`generateForEmployee`); the computed last working day is the letter's `last_working_day` (a typed one is overridden). It is **refused with 409 `EXIT_NOT_READY` and `details.missing`** until the case is approved, the clearance is complete and, once a settlement provider is registered, the settlement is paid. One non-revoked letter per type for a case. The company still needs letter settings, an approved template and the employee's profile (employee code, joining date, job title).
- `POST .../complete` closes the case: checks in order (forcing is Super Admin only; the status is `approved`; it is not your own account; it is not the last active Super Admin), then the blockers (clearance, the interview, the letters, the settlement). It takes a **claim** on the case (`closing.claimedAt`, stale after two minutes, so a double click cannot run twice), disables the person's sign-in through the same `updateUser` the Team page uses (sessions are revoked, audit `user.update`; skipped if already disabled) and then does the final atomic update that names the claim. A failure puts the claim back. `{ force: true, forceReason }` (Super Admin, reason of 5 or more letters) closes over the blockers; the case and its history then say it was forced, and only when something was really bypassed.
- **No "exited" value was added to the HR profile.** The person's account is disabled (status `disabled`), and the case says completed; the profile keeps its own status.

## The exit interview

`GET/PUT /hrms/exits/:id/interview` (audited before it answers), `POST .../interview/schedule`. The interviewer must hold `hrms.manage`. Completing it needs the date conducted, the reason for leaving and whether they may be rehired (`yes`, `no`, `conditional`). `confidentialNotes` is `select: false`: it is returned only with `?include=notes` (audited again as `hrms.exit.interview.notes`) and **is in nobody's backup**. A save carries `updatedAt` so a stale page cannot overwrite a newer one (409).

## Endpoints (`/api/v1`, all `hrms.manage`)

| Endpoint | Use |
|---|---|
| `GET /hrms/exits`, `POST /hrms/exits` | Cases (`status`, `q`, `branchId`, `overdue`, paging); record a resignation |
| `GET /hrms/exits/notice` | The notice list (`state` serving, last_day, overdue, completed, withdrawn; `endingWithin`; counts) |
| `GET /hrms/exits/clearance` | Open clearance items across cases (`key`, `approverId`, `q`, `branchId`) |
| `GET /hrms/exits/interviews` | Interviews, metadata only (no words) |
| `GET /hrms/exits/settings`, `PUT /hrms/exits/settings` | Default notice days and the responsible approver of each item |
| `GET /hrms/exits/:id`, `PATCH /hrms/exits/:id` | One case with the tracker, clearance, history and papers (audited before it answers); edit its details |
| `POST /hrms/exits/:id/review`, `.../approve` (Super Admin), `.../notes`, `.../waive-notice` (Super Admin), `.../withdraw` | The steps of the life |
| `PUT /hrms/exits/:id/clearance/:key` | Set one item (evidence files up to 5, a reason for waived / not applicable). Every item of a case carries a `version`; sent back, it is checked (409 "Someone changed this item; read it again.") |
| `GET /hrms/exits/:id/handover`, `POST .../handover/reassign` | What the person holds; give it to someone else (`ids` or `all`, one of the two) |
| `GET /hrms/exits/:id/interview`, `PUT .../interview`, `POST .../interview/schedule` | The exit interview. The read names its case (`case`: id, case number, status, last working day and the person's id, name and employee code), so a panel opened by a link needs no other read of the case |
| `POST /hrms/exits/:id/letters`, `POST .../complete`, `POST .../files` | Letters, closing (`force` is Super Admin only), attach papers (purpose `hr.exit`) |
| `GET /hrms/exits/:id/files/:fileId` | The audited opener of a paper (no-store, five-minute link) |

## Settings, files, notifications, audit and backup

- **Settings** `hrms.exit`: `noticeDays` (default **30**, shown as the default until the company sets its own; `null` puts the default back) and `approvers` (a responsible active employee per clearance item). A save that changes nothing writes nothing.
- **Files.** Purpose `hr.exit` (confidential through the `hr.` prefix: `GET /files/:id` is 403 for every role); a paper opens only through `GET /hrms/exits/:id/files/:fileId`, audited first.
- **Notifications** (in the app, to `hrms.manage` holders only, never to the leaver): `hrms.exit.new`, `.review`, `.approved`, `.waived`, `.withdrawn`, `.completed`, and `.reminder` from the hourly job (`hrms.exit`: one notice for the last working day being today and one when it has passed, each claimed on the case before anyone is told, put back if nobody could be told, and one failing case never stops the others). A reassigned lead, customer or task tells the **new holder** once (`lead.assigned`, `customer.assigned`, `task.assigned`, no reason in the text). Nothing is sent by email, text or WhatsApp.
- **Audit** `hrms.exit.<record, edit, review, approve, note, waive, withdraw, clearance, handover.reassign, interview.schedule, interview.save, interview.complete, letter, files, complete, complete.forced, view, interview.view, interview.notes, file, settings>`, and `hrms.exit.reminder`: summaries carry ids and actions, never free text. A read of a case, a handover, an interview or a paper is audited **before** it is answered; if the audit cannot be written the read is a 503 `AUDIT_UNAVAILABLE`.
- **Backup** (`exit-backup.js`): the four tables are empty for anyone without `hrms.manage`; an HR downloader who is not the Super Admin does not get their own case; the notices `hrms.exit.*` and the `exit:*` counters are left out for non-HR; audit and file rows of the downloader's own case are left out. The `Setting` row `hrms.exit` (notice days and approver ids) is in the backup of a `settings.manage` holder, like the other HRMS settings.

## Services for other areas (the settlement phase)

`registerExitProvider('settlement', fn)` and `unregisterExitProvider('settlement')` (from `exit-index.js`). `fn(ctx, resignation)` (a frozen plain object: id, caseNo, userId, status, resignationDate, lastDay, confirmedLastDay) reads only and returns `{ state: 'not_started' | 'draft' | 'approved' | 'paid', label }`; it is called on every read of a case, before a letter and before closing. Until a provider is registered the tracker step reads "Not set up yet" and the letters and completion do not wait for a settlement. Once one is registered, a settlement that is not `paid` blocks the letters and the closing (a Super Admin may force the closing with a reason), and a provider that throws or answers something else is shown as `unknown` and **blocks, never counts as paid**. The exit area never computes or stores a figure of money. A settlement whose payment was recorded as nothing paid to the employee (the net was nil, or the employee owes the company) is `paid` for the letters and the closing all the same (the record is closed), but the label the provider gives, shown in the tracker and on the case, is "Closed, nothing paid" (and "Closed, nothing paid; statement released"), never "Paid"; the settlement list and the top of the settlement's own panel word it the same way.

## Demo seed

`exit-seed.js` (demo company only, idempotent per person, every row `sample: true`, made through the same services the routes use): divya (recorded), karthik (reviewed and approved, a management note, the expense-claim item cleared, open leads to hand over) and prakash (reviewed, exit interview completed). **No case is completed**, and no login used by the tests or the browser checks is touched.

## Known limits

- **Expense claims and finance clearance are manual.** There is no claim record in the codebase to read.
- **The settlement is not part of this phase.** The tracker step and the registry are ready for it.
- **The leaver's own-case audit rows** are hidden from the backup and from the five audit readers for an HR person who is the leaver (see the review below); the Super Admin still sees them.
- **The date an auto-cleared item cleared** is when it was first seen clear, not when the person handed the thing over.
- **Reassigning skips the chat side effects** of a changed team (`recordPeopleChanged`).
- **A branch-locked caller** sees only the cases of their branch.
- **The job runs every hour, not once a day**, because each alert is claimed before it is told.
- **No pages yet.** The links in the notices (`/hrms/exits?exit=<id>`) name the page the frontend phase is to provide.

## Review of phase H4 (adversarial pass)

Tests: `backend/tests/hrms-exit-review.test.js` (each was red before its fix). What the pass found and what now holds:

- **The leaver's own audit trail.** An HR person who is leaving read the audit rows of their own exit (`hrms.exit.*`, entity `Resignation`) through `GET /hrms/audit`, the overview `recent`, the dashboard `activity`, `GET /audit-logs` and the staff report history. `ownExitAuditHidden` and `mergeHidden` (`audit-scope.js`) now leave those rows out of all five readers for the leaver; the Super Admin still sees them.
- **Handover needs an approved case.** `POST .../handover/reassign` is `409` until the Super Admin has approved the resignation (`canReassign` says so). One HR person can no longer record a resignation and move the leads, customers and to-dos at once.
- **Letters `extra` values are one line.** They go through the H3 `extraValues` rule (whitespace collapsed, name pattern, no `{{ }}`), so a typed line break cannot start a heading, bullet or paragraph on a relieving letter.
- **The leaver is not told to refresh.** The live refresh that follows a change to a case skips the leaver (unless they are the Super Admin).
- **The leaver is never the interviewer or the approver of their own case.** The interview `conductedBy` (and `schedule`), a clearance item's `approverUserId` and the company default approver copied onto their items all drop or refuse the leaver.
- **A finished interview stays finished.** After it is completed the day, the reason and the rehire answer cannot be blanked; the words can still be corrected.
- **A clearance item saved from an older page is refused (closing round).** Each item carries `version`, a count of the changes people made to it (the system's own "cleared by itself" writes do not move it). `PUT .../clearance/:key` takes it back as the optional `version` (a non-negative whole number, 422 otherwise): when the item has moved on since and the save would change something, it is `409` "Someone changed this item; read it again." The check is made twice, before the files are taken and inside the one atomic update, so two saves that name the same version cannot both win. A save that names no version, or changes nothing, is not held back. The screen sends it, reads the case again on a 409 and says so ("The case changed"); what the other person wrote is then on the page.
- **An interview saved from an older page is refused.** The interview status carries `updatedAt`, and `PUT .../interview` takes it back: when the row has moved on since and the save would change something, it is `409`. (A save that names no time, or changes nothing, is not held back.) The page keeps only what was typed, so after the re-read the boxes it did not touch show the other person's words, and a typed-in box says whose words a second save replaces.
- **A lock screen shows the title alone for a resignation or settlement notice** (`public/sw.js`, for the tags `hrms.exit.*` and `hrms.settlement.*`), like the pop-up in the app: the body names the case and the person. The phone (FCM) push still carries the body; that is the backend's to change.

Not changed, and why: approve and review carry no client-sent version, so a stale page is guarded only inside one request (a clearance item does carry one now, see above). A Super Admin who reviews a resignation is not told of it (the review tells the other Super Admins in the app), so the dialog and the case say that the approval is theirs to give instead of saying the review "tells the Super Admin". (Two things first listed here were changed afterwards, see "Hardening: rules left open by reviewers": a lost asset no longer clears the "returned" item, and the H3 `generate` route no longer makes a relieving letter or an experience certificate for a person whose exit is open.)

# Phase H5: full and final settlement

Everything here is **`hrms.manage` only** (HR and the Super Admin). The employee whose exit it is has no settlement page and is told nothing. Code: `backend/src/modules/hrms/settlement-*.js` (`settlement-index.js` is the one facade `index.js` imports), tests `backend/tests/hrms-settlement.test.js`. **MangoFlo calculates what its records say and people decide**: every figure is a line with its source, HR may change any figure with a reason, and nothing is approved until every line is explained. The settlement is **not legal advice**: the banner "Deductions and benefits must be checked against the employment contract, the applicable law and the company policy before approval" is on the record and on every statement.

## The lines (every one has a source and says whether it is computed or typed)

Money is integer paise. The totals are **always worked out on the server from the lines** (`totalsOf`); a client cannot send a total (strict bodies, 422), and what is shown, printed, paid and entered in Finance is the lines' sum even if a stored total were wrong. A **negative net is allowed**: the employee owes the company (see below).

| Line | Source | System or manual |
|---|---|---|
| Final earned salary (`final_salary`, labelled "Final salary for December 2026 (1 to 15 December)" from the real dates: the month in words, and the part of it that was worked; a whole month reads "(1 to 31 December)" as well; the lines of a payroll adjustment name their month in words too, "Bonus of November 2026"; an advance names the day it was given, "Advance given 5 August 2026") | The payroll calculation for the last part-month (`settlement-salary.js` mirrors payroll's `buildMonth`, with the days after the last working day counted as "not employed"); tested equal to payroll for a monthly and a structured salary | System |
| Overtime | The same calculation (minutes beyond the shift x the person's overtime rate) | System |
| PF, ESI, professional tax, TDS (`stat:*`) | The payroll statutory calculation on that salary (TDS is the full-month estimate) | System |
| Earlier months payroll did not pay (`unpaid_month:YYYY-MM`) | Months with no finalised payslip, counted from the first month the company finalised payroll; amount 0 until HR **confirms** (override with the amount owed, or 0, and a reason); the line suggests what the register gives | System, HR confirms |
| Bonus, reimbursement, deduction (`adj:<id>`) | Payroll adjustments not yet paid in a finalised month | System |
| Leave encashment | Unused balance of the last day's year x the daily rate, for the leave types the company listed, capped (settings) | System |
| Advances (`advance:<id>`) | The advance less its recoveries in finalised payroll months; can only be **lowered** | System, capped |
| Notice recovery | The notice days not served and not waived by the Super Admin x the daily rate, only when the company says so; can only be lowered | System, capped |
| Unreturned, damaged or lost assets (`asset:<id>:<state>`) | The asset register | **Information only, no amount**; the purchase value is never stored or printed |
| Incentives owed, gratuity and other benefits, loans, other permitted deductions, adjustments, an asset recovery | MangoFlo holds no record of them | **Manual**: typed by HR with a name, an amount above zero and a **reason**; an asset recovery must name an unreturned asset's tag in its reason |

If payroll has already finalised the **last month** for this person, the final salary is 0 with a warning (`month_already_paid`): the month is not paid twice.

## The flow

`draft` -> `verified` -> `hr_approved` -> `approved` -> `paid` -> `released`, or `cancelled` (until the payment). Every move is **one atomic `findOneAndUpdate` on the expected state and version**, so the loser of a race gets 409 and nothing is applied twice. One settlement per resignation (unique index; starting it again when a second person did at once is a 409); a cancelled one is started again on the same record, with its history kept. Numbers are atomic (`SET-<year>-<seq:4>`, counter `settlement:<year>`; a lost race can leave a gap).

1. **Start** (`POST /hrms/exits/:id/settlement`): only for an **approved** resignation. The lines are calculated; the person who starts it is the **preparer**.
2. **Edit** (`PUT .../lines`, operations `add`, `change`, `remove`, `override`, `restore`; up to 50 per request): carries the `version` the page looked at, so a screen with older figures cannot save over newer ones. `recalculate` refreshes the computed lines from the sources and keeps what HR typed and HR's overrides (a capped line is never kept above the new figure; a source that is gone drops its line, with the change in the history). Any change after a confirmation or an approval **clears** them, and the person who changed the figures becomes the preparer.
3. **Three separate confirmations** (`POST .../verify`, `step`: `attendanceSalary`, `incentivesClaims`, `benefitsDeductions`), each with the person and the time. The third moves the settlement to `verified` and tells the other HR people.
4. **HR approval** (`POST .../hr-approve`): not the person who prepared the figures (the Super Admin may).
5. **Super Admin approval** (`POST .../approve`): **Super Admin only**.
6. **Payment** (`POST .../payment`: `reference`, `date`, `mode` bank/cash/UPI/cheque/other, `note`, `version`): recorded by **a third hand**: not the person who prepared the figures and not the HR person who approved them (the Super Admin may), so the figures are prepared, approved and paid by three different people (403 otherwise; `can.pay` says so); the day is not in the future and not before the last working day; the **reference is unique in the company** (spaces and capitals do not make another one; the unique index is the guarantee). HR records what happened; **MangoFlo moves no money**. When the employee owes the company or the net is nil, nothing is paid and the record is closed: the notice to HR and the Super Admin then reads "A settlement was closed with nothing paid: the letters can be made", not "A settlement was paid" (the notification type stays `hrms.settlement.paid`).
7. **Statement** (`POST .../statement`, `GET .../statement/open`): see below. **Release** goes through the H3 documents route (`POST /hrms/documents/:id/release`); the settlement then reads "released" (`paid` lazily becomes `released` when the vault document is released).

**At every approval and at the payment the lines are compared again with their sources**: if a source changed since (a new advance, a payroll adjustment, a changed attendance day, the last working day) the answer is **409 `SETTLEMENT_STALE` with the differences**, and a recalculation starts again. Nothing is approved while a line is unexplained, a confirmation is missing or the last working day is still to come (**409 `SETTLEMENT_NOT_READY` with the blockers**). A resignation that is no longer approved blocks all of it.

## A negative net

The employee owes the company. The settlement says so in words (`negativeNotice`: "MangoFlo does not collect or recover it: any recovery is arranged outside the system"), shows `direction: from_employee`, and the payment step only **closes the record** (reference and date are still needed). No expense entry is made and no money is collected. A net of exactly 0 closes the same way (`direction: nil`).

## Finance

When the payment is recorded and the company's plan has **billing**, **one expense** is posted in the category **Employee settlement** (added to the company's category list once) for the net paid, with the payee, the payment reference, the mode and the payment day, through billing's own `createExpense`. The posting is claimed atomically (`payment.financeClaimedAt`, a claim older than two minutes is taken over, and an expense that a dead request had already made is adopted, so **retries and double clicks make exactly one**). States: `posted`, `pending`, `failed` (the payment stands; `POST .../finance` retries), `billing_off` ("Your plan does not include billing, so no expense entry was made. Record the payment in your own books."), `not_needed` (net not above zero). Billing's own `expense.create` audit row carries the amount and is visible to Finance: that is billing's behaviour, not the settlement's.

## The statement

`POST .../statement` makes the statement PDF (letterhead of the company, employee block, earnings and deductions with each line's basis or reason, totals recomputed from the lines, the net, "Noted for information" lines for assets, the approvals, the payment reference, the legal banner and signature blocks; for a settlement recorded as closed with nothing paid (`payment.direction` `from_employee` or `nil`) the last two rows read "Closed on ... with nothing paid to the employee" and "Closing reference", never "Payment recorded ... by Bank transfer", and the history and audit summary read "Closed with nothing paid to the employee (recorded as bank)" instead of "Recorded the payment (bank)") and stores it in the H3 vault as type **`fnf_statement`**, reference `FNF/<year>/<seq>`. Only after the Super Admin's approval: before the payment it is a **DRAFT (watermarked) document**, after the payment a **clean, approved one on a new version of the same document**. A statement made from older lines is `outdated` until made again; a released one is never replaced (409); a revoked one is replaced by a new document. Opening it (`GET .../statement/open?mode=view|download`) goes through H3's audited opener (no-store, five-minute link). The file uses the confidential purpose prefix `hr.`, so `GET /files/:id` is 403 for every role.

## Endpoints (`/api/v1`, all `hrms.manage`)

| Endpoint | Use |
|---|---|
| `GET /hrms/settlements`, `GET /hrms/settlements/settings`, `PUT /hrms/settlements/settings` | The list (status, search word, paging; **no amounts**; each row carries `direction` of the recorded payment: `to_employee`, `from_employee` (the employee owes) or `nil`, null until one is recorded, so a record closed with nothing paid is listed as "Closed, nothing paid" and not as "Paid"); the settings |
| `POST /hrms/exits/:id/settlement` | Start the settlement of an approved resignation (201) |
| `GET /hrms/settlements/:id` | One settlement (audited **before** it answers) |
| `PUT /hrms/settlements/:id/lines` | Edit the lines (`version`, `ops`) |
| `POST /hrms/settlements/:id/recalculate`, `/verify`, `/hr-approve`, `/approve` (Super Admin), `/payment`, `/finance`, `/statement` (201), `/cancel` | The steps of the flow |
| `GET /hrms/settlements/:id/statement/open` | The audited opener of the statement |

## Settings (`hrms.settlement`), defaults shown until the company sets its own

`encashableLeaveTypes` (**none**: MangoFlo does not decide who is eligible), `dailyRateDays` (**30**, the divisor payroll itself uses for a day), `encashCapDays` (**no cap**; an empty box clears it, it is never 0), `recoverShortNotice` (**false**). A save that changes nothing writes nothing. The typo guards (200 lines, 50 edits at a time, 100,000,000 rupees a line, 24 earlier months listed, 5 letters of a reason) are limits, not policy.

## Notifications, audit and backup

- **Notifications** (in the app, to `hrms.manage` holders only, never to the leaver; no amounts): `hrms.settlement.approval` (verified: the other HR people, not the Super Admin; HR approved: the Super Admin), `.approved`, `.paid`, `.cancelled`. Nothing is sent by email, text or WhatsApp.
- **Audit** `hrms.settlement.<create, recalculate, lines, verify, approve.hr, approve.sa, payment, cancel, statement, finance, view, settings>`; summaries carry ids and actions, never free text or amounts. A read of a settlement or its statement is audited **before** it is answered; if the audit cannot be written the read is a 503 `AUDIT_UNAVAILABLE`. The scope of the audit readers is deny-by-default for `hrms.*`, so these stay private.
- **Backup** (`settlement-backup.js`): the settlements are empty for anyone without `hrms.manage`; an HR downloader who is not the Super Admin does not get their own settlement; the notices `hrms.settlement.*` and the `settlement:*` counters are left out for non-HR; the audit rows of the downloader's own settlement are left out. The statements are employee papers (H3 filters) and their files are confidential.
- **The exit area** reads the settlement through **`registerExitProvider('settlement', settlementProvider)`**, registered once when the module loads: no settlement -> `not_started`; draft, verified and HR approved -> `draft` (with the words of each); approved -> `approved`; paid and released -> `paid`; cancelled -> `not_started` ("Cancelled: start it again"). Registered and not paid, **it blocks the relieving letter and the closing** of the case.

## Demo seed

`settlement-seed.js` (demo company only, idempotent, `sample: true`, made through the real `create`): one **draft** settlement for karthik's approved sample resignation. Nothing is confirmed, approved or paid, so nobody's exit is closed. A company that did not seed the exit demo gets nothing.

## Known limits

- **Incentives, gratuity and other benefits, loans and other deductions are manual**: MangoFlo holds no record of them and does not decide eligibility.
- **TDS is the full-month estimate** for a part-month; **leave is not pro-rated by month** (the balance of the year of the last day is used).
- **Payroll overlap is warned about, not resolved**: if the last month is already finalised the final salary is 0 with a warning; a draft month with an advance recovery scheduled gives the warning `advance_scheduled`.
- **The statement's font is Latin only** (the rupee sign prints as "Rs."), like the other vault PDFs.
- **A lost race can leave a gap in the settlement numbers.**
- **A negative net is not collected**: recovery is arranged outside the system.
- **Live refreshes**: the H3 documents service (`saveGeneratedPdf`, `revoke`) emits a tenant-wide "HRMS changed" event; the settlement's own refreshes are targeted to HR. (Since the review below this holds for every paper except the statement of a settlement.)

## Review of phase H5 (adversarial pass)

Tests: `backend/tests/hrms-settlement-review.test.js` (12; each was red before its fix). What the pass found and what now holds:

- **The leaver's own settlement in the audit readers.** An HR person who is leaving read the audit rows of their own settlement (`hrms.settlement.*`, entity `Settlement`) through `GET /hrms/audit`, the overview `recent`, the dashboard `activity`, `GET /audit-logs` and the staff-report history. `ownExitAuditHidden` (`audit-scope.js`) now leaves those rows out as it does the rows of their own exit (the Super Admin still reads them).
- **The leaver was told to refresh.** Every live refresh of the settlement area named no leaver, so the person whose settlement it was got a "changed" event each time someone worked it; all of them now pass the leaver. The statement's papers too: `saveGeneratedPdf`, `release` and `revoke` (H3) of a full and final statement tell only the people who work HR (`docChanged` in `documents.js`), not every connected employee.
- **The statement in the vault.** (a) A draft statement (made after the Super Admin's approval, before the payment) could be approved by a second HR person through `POST /hrms/documents/:id/approve` and released to the employee, round the payment: the approve route now answers 409 for the statement of a settlement (the settlement saves its final copy approved when the payment is recorded; a statement another phase stores without a settlement is approved as before). (b) The leaving HR person's own statement, with every figure, could be listed, opened, revoked and changed through the documents routes although the settlement itself is closed to them: `findDoc`, the list with its counts and their own vault now leave it out for them (404; the Super Admin may). (c) A released statement that HR revoked left the settlement "released" for ever and no new statement could be made: a revoked released statement puts the settlement back to "paid" (noticed when it is read or when a statement is made), with a history entry.
- **Focus after a step, and a payment whose answer was lost (closing round).** After an approval, a confirmation or a line, keyboard focus lands on a steady button of the panel ("Read again") and is never left on the top of the page: the panel watches the page for the slow moments (a question that is closing, the new state being drawn, a button switched off) instead of looking once or for two seconds, which failed on a slow machine when the question took longer than that to go. A dialog of the panel that is closed without a step (Escape, Cancel) gives focus back to the control that opened it (Radix does that only for a trigger, and these dialogs have none). The dialogs of the exit panels (a clearance item, the interview, the letters, completing the exit) do the same through `useReturnFocus` in `features/hrms/util.ts`, which treats the side panel that holds the opener as the place focus goes back to, not as "another dialog" that keeps it from going back; a clearance item whose save was refused as changed leaves focus on its "Update" button too. A payment request that is timed out or fails (no answer, a 5xx) is followed by **one** reading of the settlement, and the dialog says in words what it shows: recorded after all (it closes, and says the answer did not arrive), or not recorded (it stays, and pressing the button again is safe, the server refuses a second payment). The screen never claims a result it did not read.
- **What the independent review of the closing round changed in the exit and settlement screens (`backend/tests/hrms-closec-review.test.js`, `frontend/e2e/hrms-closec-review.spec.ts`).** (a) A settlement closed with nothing paid to the employee was described as a payment in three places besides the list: the final statement ("Payment recorded ... by Bank transfer" and "Payment reference"), its history and audit row ("Recorded the payment (bank)") and the badge of that history entry. They now say "Closed on ..., with nothing paid to the employee", "Closed with nothing paid to the employee (recorded as bank)" and "Closed, nothing paid". (b) The line under the link to the resignation said the letters and the closing of the exit "wait for this settlement to be paid" on a paid, a closed and a cancelled settlement; it now says what is true of its state. (c) The steps of the tracker, the history of the case and the list of what is left in the last step wrote a day the server named as `2027-01-29`; they write "29 Jan 2027". (d) A reading of a settlement, or of an exit case, that was asked for with Read again before a step and answered after it laid the older record over the step's answer: an approval or a review that the server had recorded vanished from the panel and its button was offered again. The answer of a step now gives up any reading of that record that is still on its way before it goes on the screen (`SettlementSheet` and `CaseSheet`).
- **An empty amount was zero.** An override with an amount of `''`, `null`, `[]` or `false` was read as 0 (the number parser does that) and emptied a line such as the final salary. An amount is now a number or a number written out; anything else is 422. A real 0 is still a figure HR may choose, with its reason.
- **"Record in Finance" again answered with the whole record and no trace.** On a settlement whose entry was made (or that owes nothing to Finance) the retry changed nothing, wrote no audit entry and returned every line and the history. The look is now written first (`hrms.settlement.view`), and refused with 503 when it can not be written.
- **Billing's audit row named the amount.** `createExpense` writes `expense.create` with the amount in its text, and the audit log and the dashboard's recent activity are read by people who are neither HR nor Finance. The row of a settlement's entry now says "Recorded Employee settlement expense" and no figure (the entry, with its amount, stays in Finance's list).
- **A look-alike expense stood in for the entry.** An entry made earlier by a request that died is taken instead of making a second; it was found by category and description, which are not secret. It must now also have this payment's amount and reference.

Not changed, and why: the expense entry itself (payee name, amount, reference) is in Finance's list, which is what "Finance receives the settlement payment" means; the Super Admin may give both approvals of figures someone else prepared (the rule is only that the preparer does not approve, unless Super Admin); a tenant-wide "billing changed" event follows every expense entry (billing's own); (The count of documents per person in the employee directory, and the access test "a long-lived link to a confidential file" that failed now and then, were left open here and are fixed since: see "Hardening: rules left open by reviewers".)

## Hardening: rules left open by reviewers

Tests: `backend/tests/hrms-hardening-rules.test.js` (each rule was red before its fix), `backend/tests/last-admin-race.test.js`, and the changed lines of `hrms-settlement.test.js`, `hrms-settlement-review.test.js`, `hrms-access.test.js`, `hrms-exit.test.js`, `hrms-exit-review.test.js` and `hrms-assets.test.js` (each says why it changed). What now holds:

- **A paper about the approver or the releaser (H3).** `approve` and `release` of a document whose employee is the caller are 403 unless the caller is the Super Admin (the same shape as the rule for the person who made the paper). Another HR person can still approve and release it; the route still refuses the statement of a settlement (409).
- **Exit letters only from the exit area.** `POST /hrms/documents/generate` for `relieving_letter` or `experience_certificate` is **409 `EXIT_IN_PROGRESS`** while the person has an open exit case (recorded, reviewed or approved), naming the case and pointing to the exit area's letter button, where the approval, the clearance and the settlement are checked. It stays open for a person with no case at all, and for a completed or withdrawn one. The exit area's own button calls the H3 service, so the gate is on the route (`documents-exit-gate.js`), not on the service. For the person whose own exit it is (an HR person who is leaving) the answer does not name the case.
- **A lost asset does not clear the "returned" item (H4 and H6).** The four asset items of the exit clearance stay **pending** while anything of their group is **lost**: a loan closed as lost whose asset is still missing, or was retired after being lost (`lostForUser`, `assets-api.js`). The item lists the loss (`lost`, `waivable`, and `concerns` in the detail) and the tracker says "N assets lost: found again, or waived by HR with a reason". HR **waives** it with a reason (`PUT .../clearance/:key`, `waived`); the waiver covers the assets lost at that moment (`waivedAssets`), so a later loss makes the item pending again. Waiving is refused (409) while the person still holds something of the group and when nothing of the group was lost. Finding the asset again (status to available) clears the item by itself. The purchase value is still never an amount to recover: the list carries none, and every note says any recovery is decided by people.
- **A handover goes only where it can be held (H4).** `POST .../handover/reassign`: a caller held to their own branch (a branch-scoped HR role) may hand over only to an active colleague of that branch; a lead needs a colleague who holds `leads.view`, a customer one who holds `customers.view`, a to-do any active employee. Otherwise **422** saying which (`fieldErrors.toUserId`). The earlier 400s (the leaver, a partner login, a disabled or unknown person, another company) are unchanged. An HR person cannot see leads, so handing leads to one is now refused.
- **The return (H6).** Approving a return with an outcome other than the one the inspection proposed needs a note of **5 or more letters**, checked on the server (422, `fieldErrors.note`; the screen asked already). The handover or return form that cannot be stored tells the client only the words of a refusal written for people (an `ApiError`); any other failure is logged with its detail and the client reads "The form could not be made".
- **Every amount is plain digits (`numbers.js`).** The number parser of the rest of the product (`z.coerce.number()`, `Number(text)`) read `"0x10"` as 16, `"1e3"` as 1000, `" "` and `""` as 0. In the HRMS an amount is a number or a string written as `/^-?\d+(\.\d{1,2})?$/` (a percent the same, a quantity of days or years without decimals) and nothing else: the purchase value and repair cost of an asset, the useful life and salvage percent, the lines and the settings of a settlement, the notice days and the version numbers a screen sends. An empty box is "not recorded", never 0. Money is turned into paise from the digits, not by a float multiplication (`19.99` is 1999). Page and limit of a list still use the coercing parser (they are not amounts). The shared `fields.rupees` of the rest of the product is left as it was.
- **Three different hands for a settlement (H5).** The payment is recorded by someone other than the person who prepared the figures and the HR person who approved them (the Super Admin may): the figures are prepared, approved and paid by three different people. 403 otherwise; `can.pay` is false for them. The HR approver alone would have satisfied "a different hand"; the preparer is included because the rule of the flow is that the person who prepared does not decide. This is a stricter rule than before: a company with two HR people, where one prepares and the other approves, needs the Super Admin or a third person to record the payment.
- **The employee directory does not count a leaver's own statement.** `documentFacts` (the per-person count of the directory, the one-person view and the people reports) applies the same leaver exclusion as `findDoc`: an HR person who is leaving does not see their own settlement statement in a count. The Super Admin counts everything.
- **The last Super Admin, also at the same moment (Team).** Two Super Admins who disabled, demoted or removed each other at once both counted two admins and both wrote. `services/admin-guard.js` (`keepOneAdmin`) takes a short per-company lock (one row, taken by an atomic conditional update; a holder that died frees it after 15 seconds), reads the target again and counts the OTHER active Super Admins inside it (none: 400, nothing written), writes, counts again and undoes the write if the company is left with none. It is used by `updateUser` (disable, or another role), `removeUser` and `deleteMyAccount`. Exactly one of two parallel requests succeeds. The lock row is in no backup.
- **The access test that failed now and then** tampered a signature by replacing its first character with `0`, which is sometimes already the first character (the signature is base64url: in 200,000 sample signatures that left the link unchanged 6,176 times, about 3 in 100). It now replaces it with a character that differs for certain, and asserts the link changed.

What still does not hold, or is left as it was:

- The business admin of a partner (`modules/partners/staff.js`) has the same last-admin race; it is not guarded yet.
- `policies.js` and `reports-common.js` read a version or a number with `Number(...)` (`"0x1"` is version 1); they belong to the phase that is being built and were not touched.
- A lost asset that is also still counted by a settlement keeps its "information only" line; nothing turns the purchase value into a recovery, and nothing ever should without a person deciding it.
- ~~`POST /hrms/documents/:id/regenerate` is not gated by the open-exit rule.~~ It is now, with the approval and the release of an existing exit letter and the filing of a scan of one: see "Hardening: review of the rules left open by reviewers".
- A waiver of a lost asset covers the assets lost when it was made; an asset that is lost, waived, found and lost again needs a new waiver (the second loss is a different loan).

## Hardening: payroll, backup, mail attachments and live refresh

Tests: `backend/tests/hrms-hardening-payroll.test.js` (the backup, the employee code, the release email and who is told that HR changed something; each test was red before its fix and a deliberate break of the fix turns it red again), `backend/tests/mailer.test.js` (the attachments of the mailer) and `backend/tests/sign-in-limit.test.js` (the sign-in limits). The changed lines of `hrms-documents.test.js` say why they changed (the mailer carries attachments now). What now holds:

- **The pay tables are in a backup only for payroll and HR.** `hr/backup.js` (the `hr` module's `backupFilters`, the same shape as the HRMS ones): `HrProfile` (salary structure, bank name, IFSC, last four digits), `Payslip`, `PayrollRun`, `Advance` and `PayAdjustment` come out **empty** for a downloader who holds neither `payroll.manage` nor `hrms.manage` (Finance, HR and the Super Admin hold one of them). For the same people the notices that carry a salary figure (`payroll.*`, `advance.*`) and the audit traces of pay (actions `payroll.*` and `advances.*`, and any trace about those five records) are left out. The encrypted account number is never in a backup (the field is not selected); the employee-code lock rows (`lock:employee-code`, a row of `DocumentCounter`) were already HR's (`documents-backup.js`). The README inside the ZIP says so.
- **One employee-code rule for both routes that set a code.** `employee-code.js` holds the check (another person of the company with the same code, whatever the letters' case, is **409** "The employee code X is already used by NAME.", `details` `{ field: 'employeeCode' }`) and the write under one short company lock (`withLock`), and the HR directory and `PUT /payroll/employees/:userId` both call it, so two requests for one code at the same moment, from either route, cannot both win. Only **changing** a code is checked: a person whose code already clashes (older data) can still have their pay edited. A code changed through payroll is in its audit entry (`changes.employeeCode`, before and after). There is still no unique index (an index could not be built on a company that already holds two of a code).
- **The mailer carries PDF files, and only PDF files** (`utils/mailer.js`). An attachment is `{ filename, content: Buffer, contentType: 'application/pdf' }` and nothing else: a `path`, an `href`, a `raw` part, a header or any other key is refused, so a message cannot read a file of the server or make it fetch an address; the bytes must start `%PDF-`; at most **3** files of at most **5 MB**; the name is reduced to a plain name ending `.pdf`. A refusal throws `MailAttachmentError` (`MAIL_ATTACHMENT_REFUSED`) before anything is sent, also when mail is not set up. `sendMail` answers `delivered: true` only when the server accepted the message for every recipient (a recipient the server refused is `delivered: false`, `RECIPIENT_REJECTED`).
- **A release can email the PDF.** `POST /hrms/documents/:id/release { emailEmployee: true }` attaches the PDF of the released version to a message to the employee's registered address. `email` in the reply says exactly what happened: `not requested`; `mail not configured` (nothing attempted, nothing recorded); `delivered` with `attached: true` (the only case that claims a send); or `not delivered` with a `reason` (`no email address`, `only PDF files are emailed` for a filed picture, `the PDF cannot be emailed` for one over the cap, `the send could not be recorded`, `the mail server refused the address`, `the mail could not be sent`) and a `note`; the mail system's own words are never passed on. The release itself stays done in every case. **The send is recorded first** (`hrms.document.email`: the version, the document id and the employee id, no address and no text); if the entry cannot be written the file is not read or sent. The release audit entry and the access log carry `email <status>` and no address.
- **HR-only changes tell HR's open pages only.** `refreshHr` (`common.js`, used by the exit and settlement areas before) tells the people who hold `hrms.manage` and nobody else, and leaves out a leaver (the person of a settlement statement, unless they are the Super Admin). The documents (make, approve, release, revoke, file, new scan, rename), the templates, the letter settings, the directory, the payslip files and every change of the asset area use it instead of the company-wide `changed`. The payslip run sends **one** event to each HR person when it ends, however many files it made. `changed` (the whole company) stays for what every employee reads: the news and the events.
- **Signing in is limited by failed attempts, per address and per email, separately** (`middleware/signInLimit.js`): 30 failed attempts per address and **10 failed attempts per email** (from every address together) in 15 minutes; the second step of a two-factor sign-in counts per address. A successful sign-in is counted for nothing and locks nobody; a request one limit turns away is not counted by the other (a stranger cannot use up a colleague's allowance by naming them). One person's mistakes stop only their own email, an office behind one address is not locked out by its morning sign-ins, and a password guessed at one account is slowed from one address or many. An email with no account counts the same, so the answer does not tell whether one exists. The account's own lock (five wrong passwords, 15 minutes) is unchanged. Registration, verification, password reset and invitations still count every attempt per address (30 in 15 minutes).

What still does not hold, or is left as it was:

- The payroll module's own events (`entity: 'payroll'`, `payroll.service.js`, `advances.service.js`) are still company-wide: the "My salary" page of everyone refreshes when a run or an advance changes. The news and the events (`announcements.js`, `events.js`) also tell everyone, a draft saved by HR included.
- A person who holds only `advances.manage` does not get the advance tables in a backup (payroll or HR do). The company's own bank accounts and the bank details of vendors and partners (billing, partners) are finance records, not pay, and stay in the backup of a `settings.manage` holder, as does the pay rates' setting row. The audit log viewer still shows `payroll.*` and `advances.*` traces to whoever holds the audit permission.
- `delivered` means the mail server accepted the message; a bounce that comes later is not known. The mail text names the employee and the document title (it goes to the employee).
- The per-email limit can be used to hold up one person's sign-in for up to 15 minutes by someone who sends ten wrong passwords for that email (the account lock after five does the same). Forgot-password has no limit per email, only per address. Limits are counted in the server's memory (docs/SCALING.md).
- The frontend's wording of the release dialog and `emailText` was changed with this pass; no screen shows the new `hrms.document.email` trace specially (it is in the audit history like any `hrms.` action).

# Phase H7: HR reports, the policy library, the settings overview and who holds the HR lock

Everything here is `hrms.manage`: HR and the Super Admin, nobody else. A manager, Finance (`payroll.manage` does not help), an ordinary employee, a partner login (vendor, distributor, dealer) and a customer get 403 on every route, 401 without a sign-in, 402 on a plan without attendance; another company finds nothing (404 by id, empty lists). Employees keep exactly four functions (news, events and invitations, feedback, confidential complaints); this phase adds none for them and notifies nobody. Tests: `backend/tests/hrms-reports.test.js` (27), `backend/tests/hrms-policies.test.js` (33), `backend/tests/hrms-roles-lock.test.js` (29) and the route rows of `backend/tests/hrms-access.test.js`.

## HR reports (`/hrms/reports`)

`GET /hrms/reports` is the catalogue (key, title, what it counts, the filters it takes, its columns, whether it is an estimate). `GET /hrms/reports/:key` runs one (paged: `page`, `limit` up to 100) and `GET /hrms/reports/:key/export` gives the same report as a CSV. Twelve reports, in this order:

| Key | What it is worked out from |
| --- | --- |
| `employee_documents` | Active employees and the required document types of the letter settings: present, missing, expired (`documentFacts`, the directory's own count). Filters: branch, type, state. |
| `announcements` | Per announcement and audience: reached, viewed, acknowledged (its own tracking). With `announcementId` it lists the named people who have not acknowledged or not viewed it. |
| `feedback` | Feedback tickets per category with status counts and the average hours to the first reply and to resolution. |
| `grievances` | Complaint tickets: category, status, priority, age, assigned or not, reopen requests. Totals by category, status, priority and age band. |
| `resignations` | Exit cases with notice served, by status and reason. |
| `exit_clearance` | The clearance items per case or per approver (`by=case\|approver`), from `clearanceFor`. |
| `settlements` | Settlements with earnings, deductions and net, totalled by `totalsOf(lines)` (the one totals function); money columns are numbers in rupees; finance status counts. |
| `asset_inventory`, `employee_assets`, `asset_damage`, `asset_warranty` | The asset register, what each employee holds, damaged / missing / accessories missing / unreturned, and warranty dates. |
| `asset_book_value` | A straight-line **estimate** (purchase value, salvage percent, useful life): the title, the column headings and the file name say **Estimate** and nothing is posted to any account. |

- **A report never shows what its phase hides.** Each report reads through its phase's own filter: a leaver does not see their own exit case, clearance or settlement in any report (`selfFilter`; the Super Admin does); the grievance and feedback reports show only tickets the caller may read under the H2 rule (`visibleFilter` / `officerClauses`) and never a name or a word of a confidential complaint (a ticket row is its ticket number, category, status, dates and counts). A person held to one branch (`ctx.branchLocked`) is held to it in every report (the answer's `filters.branchId` shows it).
- **Caps.** A report reads at most 20,000 records (`truncated: true` and `cap` say so, and the page says "Counted from the first 20,000 records"), a CSV holds at most 5,000 rows (`X-Truncated: true`, `X-Row-Count`), a page up to 100 rows, a query is stopped after 15 s (503 `REPORT_TOO_BIG`: narrow the filters). A second cap of 10,000 holds the people of one announcement's audience (an audience larger than that is counted from its first 10,000 people; `truncated` and the `cap` it counted from say so), and the unreturned-assets reading of disabled accounts is cut at the 20,000 as well (`truncated`). Every filter is validated (422 naming the filter; a real calendar day, `from <= to`, an id, an enum); a whole number is read by `numbers.js` as typed (`0x1`, `1e2`, ` 5`, `Infinity` are refused in plain words, an empty value is "not given", never zero); a value is at most 40 characters with no NUL; nothing reaches a database operator.
- **Every column has its own key.** The feedback report's column of tickets that have a resolution time is `withResolution` (it was a second `resolved`, which hid the status column behind it in the JSON and the CSV); `tests/hrms-report-columns.test.js` runs every report with every filter and fails on a repeated key or heading, and checks the CSV header against the JSON.
- **CSV.** UTF-8 with a BOM, `Content-Disposition: attachment`, `Cache-Control: private, no-store`. A text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with `'` (no spreadsheet formula from a name); money is a number (not prefixed). The file is `hr-report-<key>-<date>.csv` (`-ESTIMATE` for the book value).
- **A purchase value of an asset is never an amount to recover.** Only the damage report and the book value report show it; the damage report labels the column information only and carries the notice.
- **Audited first.** Every export writes `hrms.report.export` (report key, the filters as applied, the row count, whether it was truncated) BEFORE the file is built; if the entry cannot be written the file is not given (503 `AUDIT_UNAVAILABLE`). The settlement report is also audited on every JSON read (`hrms.report.view`; it carries amounts). The **feedback and grievance exports carry no row count** in the audit entry: a count would tell another reader that tickets exist which they may not read (the same reason the grievance CSV export of H2 carries none). The entries hold ids and filters, never a name, an amount or a word of any record.

## HR policy library (`/hrms/policies`)

A policy is a paper HR keeps, with versions: `HrPolicy` (title, one of 11 categories, summary, status `draft` / `current` / `retired`, up to 100 versions, a revision `rev`). `draft` can become `current` (needs at least one version) or `retired` (needs a reason); `current` can go back to `draft` or be retired; `retired` can only go back to `draft`; nothing is deleted.

- **A version is a confidential file** (purpose `hr.policy`, a PDF or a Word file whose first bytes really are one; up to the 10 MB of every upload). It is the caller's own fresh upload, claimed with one atomic update (`ref.id` still empty), so a file cannot sit on two records; another person's, another company's, another purpose's and an already-used file are 400 with the same wording for "not there" and "another company's". Lists and details show the name, type, size and day of a version, never its file id or a link. `GET /hrms/policies/:id/versions/:n/file` opens it through the audited opener (entry first, a five-minute link, `Cache-Control: private, no-store`; 503 when the entry cannot be written). `:n` is plain digits, read by `numbers.js` as typed (`0x1`, `1e0`, ` 1`, an empty or a huge one are 400 "Write the version number in plain digits"; a well-formed number the policy does not have is 404). The file cannot be opened or deleted by its id (the file guard sends everyone, HR included, to the record).
- **No torn numbering.** A version number comes from the policy's own counter; the update that pushes it names the counter it read, so several versions added at the same moment get different numbers (the loser retries, up to 6 times). `rev` (optional on a version, required on `PATCH`) turns any change since the read into 409; a status move names the status it read.
- **Audit** (all private to HR and the Super Admin, entity `HrPolicy`, the policy id and the action, never a title, summary, note or reason): `hrms.policy.create`, `.edit`, `.version`, `.status`, `.open`, `.view` (a policy's detail and the settings overview are written first; 503 `AUDIT_UNAVAILABLE` when they cannot be). `GET /hrms/policies/:id/history` is read from them.
- **Employees are told nothing.** There is no employee route and no notification. A policy reaches employees in one way: HR writes a Company News announcement (category **Company policy**) under Announcements. Every policy detail says so (`publishAsAnnouncement`, `notified: false`).
- **Backup.** The table is empty for a downloader without `hrms.manage`; its audit entries and the file records follow the same rule as every HR file. **Audit scope.** Every `hrms.policy.*` action is private (the deny-by-default rule of `audit-scope.js`); the dashboard feed and the audit log viewer leave it out.

## The settings overview (`GET /hrms/policies/settings`)

Read only, nothing stored. It gathers the company's HR settings from the areas that own them and says where each is changed and who last changed it (from the audit: name and time): exit notice days and the approver of each clearance item (`/hrms/exits`), settlement settings (`/hrms/settlements`), the letter signatory and required documents and reference series (`/hrms/templates?tab=settings`), asset life, salvage, warranty alert and repair rules (`/hrms/assets?tab=settings`), and the complaints escalation contact (`/hrms/grievances`). There is no write route (PUT, POST, PATCH and DELETE on its path change nothing). Reading it is recorded first (`hrms.policy.view`).

## Who holds the HR lock (`GET /hrms/access`)

Read only, audited first (`hrms.access.view`, private). It shows: `manage` (every person who holds `hrms.manage`: name, role key and name, status, last sign-in, branch; no email, phone or password), `self` (how many people hold `hrms.self`, by role, no names), `lock` (the rule in printable fields: who it is granted to, who assigns, who does not hold it, the four employee functions, six rules), `roles` (each role of the company, whether it is inside the lock, whether its checklist lists the permission, how many people), and `recentChanges` (the latest 50 changes to roles, features and people's roles, as ids, actions and counts: no summary, no name of a role). The partner role is never listed.

**The lock.** `hrms.manage` is held by the Super Admin role, the built-in HR role and a company role that works like HR, and only when its checklist lists it (`ROLE_ONLY`, `roleMayHold`, `effectivePermissions`). Every other role drops it at save time and again at every request, whatever a checklist or a personal grant says. `hrms.self` is every employee's; the hidden partner role holds neither and cannot be edited.

### What was proved, and what was wrong (each test was red before its fix)

| # | What | Result |
| --- | --- | --- |
| 1 | A person with `roles.manage` who is not the Super Admin could remove permissions from the HR role (`hrms.manage` included), rename it, change its scope, or do the same to Finance, a branch admin role or a role that works like HR, locking HR out of its own work. | **Fixed.** Only the Super Admin changes an admin role (`roles.service.js`, the rule that already decided who may assign one). No-op entries and ordinary roles are unaffected. |
| 2 | The same person could create a role that works like HR or runs a branch (empty checklist), or turn an ordinary role, their own included, into one (`worksLike`, `scope: branch`), which also widens its data scope. | **Fixed.** Creating or turning a role into an admin role is the Super Admin's (`POST /roles`, `PUT /roles`, `PUT /roles/:id`). |
| 3 | The same person could delete a role of the lock that had nobody in it. | **Fixed** (`DELETE /roles/:id` and `remove` of `PUT /roles`). |
| 4 | Saving a role whose `worksLike` moved out of the lock (the default keeps what members had) wrote `hrms.manage` into each member's personal grants; a later change of the role back switched it on again for all of them. | **Fixed.** A member keeps only what the role after the change may hold (`nextOverrides`). |
| 5 | Changes that touch the lock were recorded only in the ordinary audit trail (readable by anyone with the audit permission) or not at all (a person joining or leaving HR, an HR role being changed, `hrms.self` taken from someone). | **Fixed.** Each writes one extra private entry (`services/access-audit.js`): `hrms.access.assign` (a person's role, from and to), `.status` (disabled, enabled or removed, for someone inside the lock; or switched on without anyone pressing the switch: `via: invite` when the person accepted their invitation, `via: password_reset` when an administrator set a password for an invited account), `.role` (created, deleted, permissions, scope, worksLike, renamed, reset), `.grant` (a person's own features). Ids, actions and counts only. HR and the Super Admin read them in `/hrms/audit` and `/audit-logs`; the audit-permission holder, the dashboard feed and the staff report do not. |
| 6 | Already held (keeping tests added): a non-HR person cannot put `hrms.manage` on any role, built-in or company, by a new role, an edit, a reset, or the bulk save; a personal grant of it is dropped and not stored (and a value planted in the database is ignored at every request); a person with team and roles permissions cannot make themselves or anyone else HR or Super Admin (`PATCH /users/:id`, `POST /users`, invitations, `resend-invite`); HR cannot assign HR or Super Admin to anyone, themselves included, cannot change their own role or status, and cannot touch another HR person or the Super Admin (403; edit, reset password, remove). | Holds. |
| 7 | Nobody removes the last active Super Admin or switches themselves off, through any route (`PATCH /users/:id` status or role, `DELETE /users/:id`, `POST /account/delete`), also when two Super Admins do it to each other at the same moment. The Super Admin role cannot be edited or deleted and its people's features cannot be changed. | Holds (the race guard is `services/admin-guard.js` of the hardening pass; the tests here exercise it). |

## The HR overview counts

`GET /hrms/overview` gained four blocks, all counted from the tables when asked: `documents` (employees missing at least one required paper, papers missing in all, required types; a paper counts when approved or released), `exits` (open cases, and those past their last day), `settlements` (waiting for an approval: HR's, then the Super Admin's; waiting for payment), `policies` (current, draft). The exit and settlement counts leave out the caller's own case (an HR person who is leaving); a caller held to a branch counts that branch's people for the papers. The papers count reads at most 10,000 people (`COUNT_LIMITS.documentPeople`, `common.js`): beyond that it says `truncated: true` with the `cap`, the landing tile and the missing-papers report say "Counted from the first 10,000 records", and the announcements and events waiting for an answer say how many they counted (`awaitingTruncated`, `awaitingCap`). The employee's own News feed counts unread and unacknowledged posts from the database (no cap), a person's list of recipients is not cut at 10,000, and a name search in the documents, asset assignments and repairs lists counts every match.

## Endpoints (`/api/v1`, all `hrms.manage`)

| Method and path | What |
| --- | --- |
| `GET /hrms/reports` | The catalogue of the twelve reports. |
| `GET /hrms/reports/:key` | Run one report (filters as query, `page`, `limit`). |
| `GET /hrms/reports/:key/export` | The same report as a CSV (audited first). |
| `GET /hrms/policies/settings` | The read-only settings overview. |
| `GET /hrms/policies` | List (`status`, `category`, `q`, `page`, `limit`) with counts. |
| `POST /hrms/policies` | Create a draft, optionally with its first version. |
| `GET /hrms/policies/:id` | One policy with its versions (audited first). |
| `PATCH /hrms/policies/:id` | Title, category, summary (needs `rev`). |
| `POST /hrms/policies/:id/versions` | Add a version (an uploaded `hr.policy` file). |
| `POST /hrms/policies/:id/status` | Draft, current or retired (retiring needs a reason). |
| `GET /hrms/policies/:id/versions/:n/file` | Open a version's paper (audited opener). |
| `GET /hrms/policies/:id/history` | What was done to it, from the audit. |
| `GET /hrms/access` | Who holds the lock (audited first). |

## Existing tests this phase changed, and why

- `hrms-access.test.js`: the 13 new routes are on the route table (with a valid body for each policy write, so another company's request ends in 404 and not 422); the walk of five employees over every route has 120 s instead of 30 s (the list is over 200 requests long now); and another company's HR audit trail is expected to hold its own `hrms.access.assign` entry (its HR person joining the lock) and nothing of ours, where it used to be empty.
- `branch-hierarchy.test.js` (the upgrade of an old company): the expected permissions of the kept legacy role now include `hrms.self`, which every role has since version 18 (it was already red before this phase). `platform.test.js` (the Staff role's permissions) likewise.

### Review of phase H7 (each test in `backend/tests/hrms-reports-review.test.js` was red before its fix)

| # | What | Result |
| --- | --- | --- |
| 1 | `PATCH /hrms/policies/:id` with only `rev`, or with values equal to the current ones, gave the whole policy back with no `hrms.policy.view` entry. | **Fixed.** The look is recorded first, like `GET` (no entry, no answer: 503). |
| 2 | The 100-version limit of a policy was raced: with 98 versions, six parallel `POST /policies/:id/versions` all succeeded and the policy held 104. | **Fixed.** The push is filtered on the 100th slot being empty, and a retry re-checks the cap. |
| 3 | The `hrms.report.export` entry of `resignations`, `exit_clearance`, `settlements` and `asset_damage` carried `rows`. The count includes the leaver's own case, settlement or held assets, which the leaver's own view leaves out; the leaver reads that entry in `/hrms/audit`, so the difference shows the leaver that their own exit exists. | **Fixed.** These reports set `noRowCountInAudit`; `truncated` stays. |
| 4 | `hrms.policy.open` wrote the uploader's free-text file name in the audit summary. | **Fixed.** `openConfidentialFile` takes `named` (default true, other phases unchanged); the policy paper passes `false`. |
| 5 | "Delete old data" of the staff logins (`POST /data/wipe`, `what: ['users']`) erased HR holders with no `hrms.access.status` entry. | **Fixed.** One entry per erased person, before the erasure. |
| 6 | Held (tests kept): forged, expired, stranger and alg-none tokens give 401; fuzzed report queries never give a 5xx; the audit viewer, the dashboard feed and the staff report show no `hrms.access`, `hrms.report` or `hrms.policy` row to an audit-permission holder; a policy paper cannot be claimed twice or after deletion; `PATCH /users/me` ignores role and grants; two HR people cannot promote each other at once. | Holds. |

### Second review of the H7 screens (confidentiality and truthfulness; `frontend/e2e/hrms-reports.spec.ts`, the tests named "Review:")

| # | What | Result |
| --- | --- | --- |
| 7 | The JSON of the reports, the policies, the settings overview and the holders of the HR lock had no `Cache-Control` and carried an ETag, so a browser stored the body (names, settlement amounts, who holds the lock) and asked about it again with `If-None-Match` on the next look; it stayed on a shared computer after sign-out. Only the CSV and the paper opener sent `private, no-store`. | **Fixed.** `backend/src/modules/hrms/no-store.js` is mounted ONCE, on `/hrms` in `modules/hrms/index.js` before every area's routes (every answer under `/hrms`, errors included; the file routes and the CSVs keep their own stronger headers; nothing outside `/hrms` changes). A new area cannot forget it. Tests in `hrms-reports`, `hrms-policies` and `hrms-roles-lock` were red without it; `tests/hrms-no-store.test.js` is a table of one read per area. |
| 8 | A call to `invalidateQueries()` for every query (the Help assistant after a confirmed action, Mango approvals, deleting old data, the Super Admin's branch switch) read an audited screen again on its own: a settlements report, an open policy or the holders page each wrote another `hrms.report.view`, `hrms.policy.view` or `hrms.access.view` entry the person never asked for. | **Fixed.** `features/hrms/audited.ts` (`useAuditedRead`) answers such a refresh from what the page already holds; only the person's own press (Run, Try again, Read it again) or a new key reads. No refetch on focus, on coming back online, or after a refusal. |
| 9 | Held (tests kept): every report figure on screen equals the API's (the browser adds up nothing), a formula or markup in a title is plain text and a `'`-prefixed cell, the leaver sees none of their own exit in any report, count, tile or total, and the loser of a race on one policy is told in the server's words with no success claimed. | Holds. |

## Known limits of phase H7

What exists: the four screens of this phase are built and tested in a real browser (`frontend/e2e/hrms-reports.spec.ts`): **Reports** (`/hrms/reports`: the reports, each with a CSV download), **Policies** (`/hrms/policies`: the library, its versions and the current one), **HR settings overview** (`/hrms/policies/settings`, read only) and **Roles & Permissions / who holds the lock** (`/hrms/access`, read only; roles and people are changed on the Team page by the Super Admin). All four are for HR and the Super Admin (`hrms.manage`); no other login reaches them.

What is left open, and why:

- A person with `roles.manage` who is not the Super Admin may still shape the **ordinary** roles, including widening the data scope of one (their own included) to "all". That is a data scope, not the HR lock; it is the same trust as holding `roles.manage`, which only the Super Admin hands out.
- The business admin of a partner (`modules/partners/staff.js`) has the same last-admin race as before; it is not part of the HR lock.
- The report reads are capped: **20,000 records** per report, **10,000 people** in one announcement's audience and in the count of people missing papers, and **5,000 rows** in a CSV. A company beyond that narrows the filters; there is no streaming export. Nothing stops silently any more: the answer carries `truncated: true` and the `cap`, the screens say "Counted from the first N records", and a CSV says so in `X-Truncated`.
- **PDFs print "Rs."**, not the rupee sign: the standard PDF font has none, so a letter, a payslip or a statement shows `Rs. 1,500.00` (the screens and the CSVs keep the figures as numbers).
- **Notices are in the app.** HR notices reach a person through the bell, the live refresh of an open page and the push of the phone or the browser; nothing goes by SMS or WhatsApp, and the only email the HR area sends is the release of a letter when HR asks for it (the answer says plainly whether it was delivered and whether the file was attached). The push to an Android phone carries only "HR update / Open MangoFlo to read it" for every `hrms.` notice, with the same tag and link, so the lock screen shows nothing of a person, a case, an amount or a paper (`phoneNotice` in `modules/push/index.js`, `tests/push-hrms.test.js`); the browser's push and the pop-up inside the app hide the text of an exit or a settlement notice (the title alone shows) and still show the title and the text of the others (an announcement, an event, a paper, an asset, a complaint).
- Policy papers are PDF or Word only and open by a five-minute link; there is no inline preview, no e-signature and no acknowledgement by employees (an announcement with "acknowledgement required" is how a company asks for one).
- `recentChanges` shows the latest 50 changes (it says so in its note) and reads the older entries (`roles.save`, `user.update`, `user.features`) as they were written; entries from before this phase have no `hrms.access.*` twin. The founding Super Admin of a company is recorded by the registration of the company (`tenant.register`), not by an access entry; there is no route that imports people.

Closed in the closing round (each with a test that was red before): a draft or scheduled announcement or event, a post for one branch only and what an employee did to a post no longer show in the audit viewer or the dashboard feed (every `hrms.` action is private); the two counts that stopped silently at 10,000, and every other count, total or report that was cut by a hidden limit; the feedback report's repeated column key; strict numbers in a policy's version address and in the reports' whole-number filters; one central `no-store` for every `/hrms` route; the words of the access page; the file purposes declared by their areas; an invitation accepted, or a password set for an invited account, by someone who holds the HR rights is recorded like every other change to who holds them, and an account switched off after being invited is no longer switched on by the old link.

Found by the independent review of the closing round (`backend/tests/hrms-closea-review.test.js`, red before its fix): the same draft, scheduled and one-branch posts and events (with the comments, receipts and answers on them, the notices that name them and their pictures) were still in a BACKUP for a person who may manage the settings and is not HR. `news-backup.js` now leaves those tables empty, and the notices (`hrms.announcement*`, `hrms.event.*`) and the `news.` pictures out, for a downloader without `hrms.manage`; HR and the Super Admin get them. The backup README says so.

## Hardening: File links by id

`GET /files/:id` gave any signed-in employee a 12-hour signed link to every file whose purpose was not an HR, vendor or news one, and file ids run in sequence: one employee could walk through chat pictures, customer messages, payment proofs, attendance selfies and receipts. Code: `backend/src/services/file-guards.js` (the one registry), `controllers/files.controller.js`, `services/files.service.js` (`assertUploadQuota`). Tests: `backend/tests/file-guards.test.js` (a table over every purpose; each rule was shown red by breaking its fix), and the changed lines of `hrms-access.test.js`, `hrms-assets.test.js`, `hrms-documents.test.js`, `phase-k-vendors.test.js` and `platform.test.js` (each says why). What now holds:

- **One guard per purpose, used by every route that turns a file id into a link or bytes** (`GET /files/:id`, `DELETE /files/:id`; the record APIs still hand out their own links to people who may see the record, and `GET /files/:id/raw` is still the signature-checked capability). The rule: the uploader always (an HR or vendor paper only until it is on a record, and an HR one never with a link); anyone else only once the file is on a record (`ref`, set by the module that owns it) AND they may see that record, asked the way the record's own API asks (a chat's members, a ticket's scope, a to-do's assignee and giver, an attendance row's team, a WhatsApp chat's number and assignee, a conversation's kind, `payments.verify`, `expenses.view`, and so on). The registry lists each purpose with its rule in words (`registry()`).
- **A purpose nobody is named for is denied.** An unknown purpose is its uploader's alone, so a new purpose cannot be forgotten; it stays closed until someone writes its rule. The HR purposes are not listed in the guard file: each area declares the one it owns (`declareHrPurpose` in its `*-catalog.js`: `hr.doc` documents, `hr.asset` assets, `hr.exit` exit, `hr.grievance` complaints, `hr.policy` policies; `modules/hrms/file-purposes.js` is the registry), and the guard's HR entry, the upload rule and the tight quota read that registry. A declaration says who uploads (`uploadBy`, default `hrms.manage`) and whether the tight quota applies (`tightQuota`); an `hr.` name nobody declared is confidential and HR-only all the same. `tests/hrms-file-purposes.test.js` checks the in-code registry: every `hr.*` name an HR module exports is declared by its owner, and a newly declared purpose is guarded with no edit to the guard file. `tests/file-guards.test.js` reads `backend` and `frontend` source and fails when a purpose used in the code (`saveFile`, `assertFiles`, the upload calls, a constant named `…PURPOSE`) is not in the registry, and when a registry entry is no longer used.
- **A colleague gets 404, never 403.** Ids are not confirmed. The only 403 is for a person who holds the permission to an audited paper and is sent to its own route: HR (`hrms.manage`) and the employee who sent it, for an HR paper that is on a record ("Open this file from the HR record it belongs to"); whoever reads vendors, for a vendor's paper that is on a vendor. Before a file is on a record it is its uploader's alone, for HR, the Super Admin and vendor readers too (this used to be a 403 for them; three tests changed for it). A file that is not on a record, of any purpose, is not fetchable by its id by anyone but its uploader, however old.
- **`DELETE /files/:id`** asks the same question first (404 for a file the caller could not open). A file on a record is taken off through the record, never by its id (403), except by an administrator (`settings.manage`); a file of HR, a vendor or news is never removed by its id once it is on a record. An unattached file is removed by its uploader (what the forms do when a person cancels).
- **Who may upload.** Every `hr.*` purpose needs `hrms.manage`, except the ones whose area declared `uploadBy: ['hrms.self', ...]`: today only `hr.grievance` (any employee; a partner login is still refused). `news.*` needs `hrms.manage`. Any other purpose is any signed-in person's to upload.
- **Quotas on `POST /files`** (429 `UPLOAD_LIMIT`): per person, for any purpose, at most 150 files and 600 MB that are not on a record and are not older than 7 days. A purpose declared with `tightQuota` (today the complaint's attachments, `hr.grievance`) is held tighter: 30 files and 150 MB in 24 hours (every one counts, on a ticket or not), and 10 files and 100 MB waiting for a complaint that was not sent. The numbers are `UPLOAD_QUOTA` in `files.service.js`. A file older than 7 days and never attached stops counting, so an abandoned form never locks a person out.
- **Attaching.** Task proof photos and voice notes, and the header picture of a WhatsApp template or campaign, now set their file's `ref` (`linkFiles`), so the by-id rule and the quota know they are used. The Super Admin has no bypass for a private chat, a conversation or a WhatsApp chat he or she may not read (the same as the record APIs).

What still does not hold, or is left as it was:

- **A signed link already handed out keeps working for its 12 hours** (5 minutes for a confidential one); the by-id rule stops new ones, it does not recall old ones. The frontend never calls `GET /files/:id`, so no screen changed.
- **The quota is on `POST /files` only.** The portal and customer upload routes (partner payment proofs, credit papers, vendor invoices, a customer's conversation files and service requests) call `saveFile` themselves and have only their rate limiters.
- **Nothing removes the files that were never attached.** They stop counting after 7 days and nobody but the uploader can open them, but the bytes stay in storage until a clean-up job is written.
- **`mail.attachment` and `whatsapp.audience` files are never put on a record** (they are uploader-only), so they count against the quota for 7 days. The prefix match of `assertFiles` (`whatsapp.`, `field.`, `grn.`) and the few callers that attach a file of another person (the company logo, signature and seal, a product photo, a WhatsApp template picture) are as they were.
- The Outreach module keeps no files, so it has no rule.

## Hardening: review of the rules left open by reviewers

An adversarial pass over "Hardening: rules left open by reviewers" (above): each rule was attacked through every route that reaches it, with real requests and parallel ones. Tests: `backend/tests/hrms-hardening-rules-review.test.js` (each fix below was red before it; the fixes were broken again and the tests failed). What was wrong, and what now holds:

- **An exit letter could still be made round the exit area (H3 against H4).** The first round closed `POST /hrms/documents/generate` only. Three roads stayed open for a person whose exit is recorded, under review or approved: (1) **filing a scan** of a relieving letter or an experience certificate (`POST /hrms/documents`, filed approved, and one release later the employee was told the letter is ready); (2) a **draft made before the exit was recorded** (or a scan filed before it) that HR makes again (`.../regenerate`), approves and releases in Employee documents, so no Super Admin approval, no complete clearance, no paid settlement was asked; (3) the two rules did not agree, because the exit area's `EXIT_NOT_READY` list was checked only when the exit area itself made the letter. Now the filing of a scan is **409 `EXIT_IN_PROGRESS`** exactly like `generate` (`assertOutsideOpenExit` on that route too), and `regenerate`, `approve` and `release` of an **existing** relieving letter or experience certificate are **409 `EXIT_NOT_READY`** with `details.missing` (the same list as the exit area's letter button: `lettersBlockers`) while the person has an open exit case (`assertExitLetterMayGoOn`, `documents-exit-gate.js`). The letters the exit area makes are made when that list is empty, so its own flow (make the letter there, approve and release it in Employee documents) is not stopped, unless something became pending again in between (an asset given after the clearance): then the letter waits until it is cleared, as the exit's own completion would. For the person whose own exit it is the answer does not name the case.
- **A lock row was left behind when an organization was deleted for good.** The last-admin guard keeps one row per company (`admins:<company id>`, no `tenantId` path, so the sweep of `purgeTenant` by tenantId never reached it). `purgeTenant` now deletes it.
- **Checked and found sound** (tests added, no change needed): a laptop found missing by an **audit run** (`applyMissing`), one marked missing while its **return waits for approval**, and one lost by a person, found, lent to someone else and lost again (the second loss is the second person's, not the first person's: the "last loan" check of `lostLoansOf`); three Super Admins disabling one another in a circle at once (two requests work, one admin is left, every round), and a Super Admin deleting their own account while the other is removed.

What still does not hold, or is left as it was:

- `PATCH /hrms/documents/:id` (title, last day), `POST /hrms/documents/:id/revoke` and the filing of a scan about **oneself** are not held to "the person it is about" as `approve` and `release` are. They do not approve or release anything; the audit log and the document's access log record them. If the rule is meant to cover every decision about a paper, that is a separate, wider rule.
- The business admin of a partner (`modules/partners/staff.js`, `updateMember`) has the same check-then-write race as the Team page had; `keepOneAdmin` is written for the company's Super Admins and is not used there yet.
- The exit clearance reads the lost assets of every case of a page with one `lostForUser` per person (as it reads `outstandingForUser`): up to two more queries per case, at most 500 cases in the pending-clearance list. Not batched.

## Hardening: review of the file links by id and the upload limits

An adversarial pass over `services/file-guards.js`, `services/files.service.js`, `controllers/files.controller.js` and the modules that put files on records. The guard and its registry held (every purpose, 404 for a colleague, 403 only for the audited HR and vendor papers, a company's files invisible to another company). What was wrong was around it, and each item below has a test in `tests/file-guards-review.test.js` (or `tests/whatsapp.test.js`) that was red before its fix and fails again when the fix is taken out.

- **A `purpose` sent as a list stored bytes that nothing counted.** `purpose[]=hr.grievance` passed the purpose pattern as text, wrote the file to storage, and then failed when the row was saved (`Cast to string failed`, 422): the bytes stayed, with no row, so the quota could not see them and nothing removes them. `purpose[x]=…` (an object without a prototype) made the guard throw a TypeError (500). `POST /files` now refuses anything but text as the purpose with 400 before anything is read or stored.
- **Deleting and uploading again did not give the storage back.** A removed file is only marked deleted, and a marked file stops counting against the quota, so a person at their limit could remove one file, upload another, and repeat, with every round adding bytes that nothing counted (measured: 3 rounds at a limit of 10 left 13 files in storage). `removeFile` now deletes the bytes of a file that is on no record (a file on a record keeps its bytes, as before). The quota message no longer says "try again tomorrow" (the window is 7 days) and now says what helps: attach them, or remove the ones you do not need.
- **Uploads sent together passed the limit together.** The count was taken before the file was stored, so 30 uploads at once at a limit of 10 were all accepted (measured). `POST /files` now counts again after storing, and takes its own file back (429) when the person is over: the last file stored always sees all the others, so the limit holds; the price is that a burst right at the limit can be refused as a whole and retried.
- **Email attachments and the list of a WhatsApp campaign were never put on a record,** so they counted as "not used" for 7 days: a person who emails attachments all day would have been refused every other upload (an attendance selfie, a receipt) after 150 of them. A sent (or failed) email now puts its attachments on its `MailLog`; a campaign built from a CSV puts that file on the campaign (both stay uploader-only by the registry: `mail.attachment` and `whatsapp.audience` ignore where they are).
- **Sending a template from a chat took the template's picture away from it.** `linkFiles` in the chat send overwrote the picture's record (`WaTemplate`, set by the builder) with the chat, so the people who may read the template lost it by id and the chat's people gained it. A picture or file that belongs to a template or a campaign now stays with it when it is sent into a chat; a picture picked for a chat still goes with the chat.

Still not holding, or left as it was:

- The quota is still on `POST /files` only. The customer pages' upload (`/my/:slug/files`) has no user to count against (the file's `ownerId` is empty for an end customer), and the partner portals' uploads (`portal.payment`, `portal.credit`, `portal.invoice`, `portal.message`) have only their rate limiters (30 a minute). They need a quota keyed on the customer or the partner login: a new decision, not a one-line guard.
- The bytes of a file that was on a record and was then taken off it by the record (an expense receipt removed, a vendor paper replaced, a price list retired) stay in storage: those modules mark the row deleted themselves. A clean-up job for them and for unattached files older than 7 days is still to be written.
- `assertFiles` still matches a purpose by prefix (`whatsapp.`, `field.`, `grn.`), and the few attach routes that accept another person's file (`ownOnly: false`: the company logo, signature and seal, a product photo, a template's stored picture) are as they were.

## Hardening: review of payroll, backup, mail attachments, live refresh and the sign-in limits

Adversarial pass over the hardening "payroll, backup, mail attachments and live refresh" above. Tests: `backend/tests/hrms-hardening-payroll-review.test.js` (14). Attacked with real requests: every pay table and the payslip files in a backup for each kind of downloader, a code set from both screens (lookalikes, other scripts, control characters, a branch-held payroll manager), the two routes racing for one code, a release with the email box ticked (three at once, a title that tries to start a mail header), every route of the assets area for who is told, and the sign-in limits at the numbers of the app with guesses that arrive together. Two things were wrong; each test was red before its fix and a deliberate break of the fix turns it red again.

- **The payroll screen took any text as an employee code, and the directory did not.** `PATCH /hrms/employees/:id/profile` has always refused a code that is not letters, digits, spaces and `. _ / -`; `PUT /payroll/employees/:userId` took 30 characters of anything. So a lookalike of someone's code (`EMP001` followed by a zero-width space, a letter from another script) passed the payroll screen, was not the "same" code for the uniqueness check, and made a second holder of a code that looks taken; a code with a picture letter, Tamil or Hindi letters, markup or a line break was stored too, and the company's printed forms (handover form, payslip file name) cannot show it. The form is now one rule for both routes: `code-form.js` (`CODE_PATTERN`, `CODE_MESSAGE`, no imports) is the directory's validator and is checked in the same step as the uniqueness (`writeWithFreeCode`, before the lock is taken). A refused code is **422** `VALIDATION_ERROR` with `details.fieldErrors.employeeCode`, the same answer the directory gives, and nothing of the request is saved. Only a **changed** code is checked, so a person whose older code has another form can still have their pay edited and keep the code; it must be of the right form when it changes.
- **"The employee code X is already used by NAME" named a person the caller may not see.** A payroll manager held to one branch (a role that works like Admin staff with `payroll.manage`) reaches only the people of that branch (and of no branch): the payroll screen answers 400 for anyone else. The 409 of a clash named the holder whatever branch they were in. Now a held caller is told the clash and not the person ("... is already used by another employee.") when the holder is of another branch; the holder of their own branch, or of none, is named as before, and HR, Finance and the Super Admin (every branch) are told the name as before.

What was attacked and held (tests added as guards, they pass without a change): the payslip PDFs (`files/hr.payslip/...`) are in the backup of HR and the Super Admin only, not of someone who manages the settings and not of payroll; a release with `emailEmployee` asked three times at once mails once (one 200, two 409); a document title with `\r\nBcc:` does not start a header on the wire (nodemailer folds it into the subject) and the recipient list is the employee alone; every asset route (register, edit, photos, status, assign, handover form, acknowledge, return, reject, approve, repair raise/start/complete/cancel, audit open/mark/close, settings) tells the HR holders' pages and nobody else, none to the company; the limiters built from the app's own numbers (`SIGN_IN_LIMITS`) turn away the 11th failure of an email and the 31st of an address, through the real route with those numbers switched on, and 16 wrong guesses sent at once get an answer from the password check four times, not sixteen.

Still not holding, or left as it was:

- The backup is the whole company's, whatever branch the downloader is held to: a person with `settings.manage` who is also held to a branch (and holds `payroll.manage`) gets every branch's pay tables, as they get every branch's customers and leads. Holding the backup to a branch is a separate piece of work.
- Service salary cuts (`MaterialIssue`, a missing-material decision) keep the name and amount of each person's cut on the issue itself; the backup's pay filters hold the advance (`Advance`) that carries it out, not the issue. Whoever manages the settings still reads it in the `materialissues` table.
- A code of an old profile that the new form refuses (older data) is not rewritten: the screen keeps showing it, and a change to it must be of the right form.
- The per-email sign-in limit is still memory-per-process and a stranger can use it to hold up one person's sign-in (see the hardening above); a burst of guesses is counted when it arrives, so the limit holds however many are sent together, but each server counts alone.
