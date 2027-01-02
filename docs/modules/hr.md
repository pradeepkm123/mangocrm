# HR: attendance, leave, payroll, advances, holidays, job vacancies

Backend modules and frontend feature folders:

| Part | Folder | Plan feature |
|---|---|---|
| Attendance, leave and permission, company leave, payroll, advances | `backend/src/modules/hr/` | `attendance` (every path returns 402 `PLAN_UPGRADE_REQUIRED` without it) |
| Holidays and birthdays | `backend/src/modules/holidays/` | none (every plan) |
| Birthday Automation | `backend/src/modules/birthdays/` | none (every plan) |
| Job Vacancies | `backend/src/modules/vacancies/` | none (every plan) |
| Pages `/attendance`, `/payroll`, `/holidays` | `frontend/src/features/hr/` | same as the API |
| Page `/vacancies` | `frontend/src/features/vacancies/` | none |

## What it does

### Attendance
- **Check-in and check-out** from the browser with GPS (`lib/geo`). The location is always required and saved with the punch (400 `LOCATION_REQUIRED` without `lat` and `lng`); the register shows it with a map link. When offices are set up, it is also compared with the nearest office, and GPS accuracy is given up to 100 m benefit of the doubt. The Today banner names the office it checks against, or says "the nearest office" when there are several (the demo has the head office and the Bhubaneswar and Kolkata branch offices). A punch outside the radius follows the `geofence` setting ("Punch outside the office radius" in Settings):
  - **Allow and flag** (`flag`, the default): saved at once with `outside: true` and no approval. HR and the Super Admin (everyone with `leave.approve`) get an `attendance.outside` notification with who, in or out, the distance, the office and the time. The person who punched isn't notified, and punches inside the radius notify no one. A company role that works like HR but is held to a branch (or to a team) is told only about the people it covers, the same rule that lets it decide their requests.
  - **Ask for approval** (`request`): 400 `OUTSIDE_OFFICE` with `details.request`. The app opens the check in / out request, and the punch is made when HR or the Super Admin approves it.
  - **Block** (`block`): 400 `OUTSIDE_OFFICE`, with the distance in `details`.
- **Check in / out request** (Attendance request, "Not at office? Send request" in Ask for approval mode, "Forgot to check in or out? Send request" otherwise, or a day in the calendar): for a day worked away from the office or a forgotten punch, today or up to 30 days back. It sends the location pin, the times, **where they worked** (Office, Home, Customer site or Other place) and an optional reason. Nothing is picked for them. Send stays pressable, and pressing it with something missing names what to fill. Office and Home need nothing more. They are sent as the office's name (the nearest to the pin if there are several, or the one picked) and as "Home (work from home)". Only Customer site asks for the customer (from the CRM with `customers.view`, or typed). Other place asks for the place. The approver sees the place with how far the pin was from the office. Approving it makes the punch.
- **Selfie** with each punch: off, optional or required. It is uploaded as a file with purpose `attendance.selfie`, and the API checks the purpose and tenant.
- **Late marks** are counted after shift start plus grace minutes. There is no late mark on a day with an approved morning permission, or on a day off.
- **Half day**: a day with fewer worked hours than `halfDayHours` counts as half.
- **The day status** comes from one function (`dayStatus` in `hr/calendar.js`), which both the register and payroll use. Precedence is:
  1. Not yet joined
  2. Admin override
  3. Punches (work on a day off is marked as extra)
  4. Company leave
  5. Office holiday
  6. Week-off
  7. Approved full leave
  8. Half leave
  9. Absent, today or upcoming
- **Views**:
  - My register: a month calendar with day details and selfies. Week-offs and holidays are green (a lime fill with darker lime text); Present is a bluer green, and every day also shows its label (check-in time, Off or the holiday's name). For HR and the Super Admin, a holiday's day details link to the Holidays page to rename, move or remove it.
  - Team today board: in, late, not in yet, on leave, absent, off.
  - Team register: month totals per person with rankings and a CSV export.
  - Overview: the whole organization, daily chart, rankings, leave in the next 14 days and the number of requests waiting.
- **Corrections** (`attendance.manage`) set the check-in or check-out time, or override the day status. A reason is required. Each correction is stored on the day, written to the audit log, and sent to the person as a notification.

### Leave and permission
- **Leave:** a type from settings, a date range or a half day (first or second half), and a reason. Days are counted as working days only, so week-offs and holidays are skipped. Overlapping requests return 409, with `details.clash`.
- **Permission:** a date with a from and to time, at most 4 hours.
- **Approvers** are HR and the Super Admin only: `leave.approve` is kept to the Super Admin, the HR role and a company's own roles that work like HR, whatever a role or personal grant says. Admin staff and Sales admin see their branch's requests (`attendance.view_team`) without the approve buttons. Only the Super Admin decides their own request, so HR's own leave goes to the Super Admin. Who is told of a new request is worked out when it is sent (`backend/src/modules/hr/deciders.js`): every active login that holds `leave.approve` at that moment and covers the applicant (`attendance.manage`, or a role whose scope takes in the applicant), never the applicant and never the person who applied for them. The applicant is notified of the decision.
- **Cancelling:** a pending request is cancelled at once. An approved request needs a reason, and an approver must accept the cancellation (`/cancel-decide`).
- **Company leave or permission** (for a festival, a power cut or an event) can go to everyone, which takes a snapshot of active members, or to chosen people. It can be cancelled for everyone or for some people. It is never taken from anyone's own leave.

### Payroll
- **Salary structure:**
  - Basic, HRA and allowances (gross is their sum) and TDS per month.
  - Flags for PF, PF on capped wage, ESI and professional tax.
  - Joining date: days before it are unpaid.
  - Employee code and date of birth.
- **Rates** (`payroll.rules` setting), all of which can be edited:
  - PF 12% of basic, with an optional cap on the basic wage (₹15,000), rounded to the rupee.
  - ESI 0.75% of gross when gross is at most ₹21,000, rounded up.
  - Professional tax by monthly slabs on earned salary.
- **Bank details:** the account number is encrypted with AES-256-GCM (`ENCRYPTION_KEY`, the shared `encrypt`/`decrypt` helpers) and is write-only. Responses show only `XXXX1234`. The number is decrypted only for the bank transfer CSV, which is audited (`payroll.export`).
- **Monthly run:**
  - Paid days = days in the month − (absent + unpaid leave + days before joining).
  - Earnings are pro-rated by paid days, then bonuses and reimbursements are added and statutory deductions, other deductions and advance recoveries are taken off.
  - Recomputing keeps slip ids stable.
  - **Finalise** recomputes once more and then locks the month. While a month is locked, corrections, leave decisions and cancellations, company leave, office-holiday changes and adjustments for it return 409. **Reopen** unlocks it.
- **Send slips** tells each employee of their own slip in the app. Email is sent only when SMTP is configured, only to a login that was told in the app (so never to someone switched off or no longer allowed to read salary), and to the address the login has now; otherwise the response says `email: { delivered: false, reason: 'SMTP_NOT_CONFIGURED' }` and the UI shows that. `notified` counts the logins told, and `email.skipped` the slips whose login was not.
- **Salary slip** view, with print or save as PDF (a hidden print frame with escaped HTML). An employee sees only their own finalised slips; anyone else gets 404.

### Advances
- An advance has an amount, a date given, a recovery per month and a start month. Each time payroll runs for a month, the advance creates or updates an `advance_recovery` PayAdjustment. These can only be changed through the advance.
- **Pause** or **resume** recovery. **Write off** cancels the advance; recoveries in finalised months stay. **Delete** is refused once anything has been recovered in a finalised month.
- **Balances** show recovered (finalised months), scheduled (draft months), outstanding and written off, per advance and per person.
- The employee is told in the app of an advance given (`advance.given`) and of a pause, resume or write-off (`advance.updated`). `POST /advances` answers `notified: true|false`, and the screen says so: a login that may not read salary (`payroll.self`) is not told.

### Holidays and birthdays
- **Year list:** government, festival or special day. **Office closed** feeds attendance and payroll; a special day stays a working day.
- **Last Saturdays off** (`holidays.manage`: HR and the Super Admin): the last Saturday of every month in the chosen year becomes an office holiday (kind `special`, named "Last Saturday holiday" unless renamed, for all branches or one). Only days from today on are added, so earlier months' attendance and payroll do not change. A date that is already an office holiday for the same staff, or already has a day of that name, is skipped. Each day is an ordinary entry afterwards (rename, move or delete it) and carries `repeat: 'last-saturday'`.
- **Copy to next year** copies each day to the same date. Festival dates must then be checked by hand. Last-Saturday days are not shifted: they go on the next year's last Saturdays.
- **Birthdays:** today and the next 30 days, showing day and month only. The date of birth is stored on the HR profile, not on User. Anyone can set their own date of birth; `holidays.manage` can set anyone's (so can `payroll.manage`, in Team → Edit member).
- **Birthday wishes:** sent by Birthday Automation (below).
- **Date of birth and mobile number** are also set in Team → Edit member (`dob` on `POST /users` and `PATCH /users/:id`). `GET /users` returns `dob` only to people with `team.edit`.

### Birthday Automation (`birthdays.manage`, the Super Admin by default)
- **Settings:** on or off, sending time and time zone (09:00, Asia/Kolkata by default), channels (WhatsApp, email), the email subject and message with `{name}`, `{first_name}` and `{company}`. WhatsApp needs a connected number and a Meta-approved template with at most two blanks ({{1}} = first name, {{2}} = company name). New WhatsApp accounts get the ready-made draft `crm_birthday_wishes` to send to Meta for review. Email goes through the organisation mail relay (Mail → Settings).
- **The job** (`birthdays.automation`, every minute): from the sending time on the day, in the company's time zone, each person whose birthday it is (active or invited) gets "Happy birthday" in the app and the wish on each channel that is on. Every other active person gets a heads-up. `birthdayWishedOn` on the HR profile claims the day, and each channel has one history row, so nothing is sent twice. People who have left get nothing. A 29 February birthday is kept on 28 February outside leap years.
- **Delivery history** (`BirthdayWish`): one row per person, birthday and channel, with the address, status and the provider's answer. A row is "sent" only when the SMTP server or Meta accepted it. If a channel is not set up, or the person has no email or mobile number, the row is "failed" with the reason. A failed row can be sent again. Demo-seed rows are marked `sample` and cannot be sent again.
- **The page:** tiles for today's birthdays, the next 30 days, messages sent and failed messages, all counted from the data. Also today's list with each channel's status, upcoming birthdays, people without a date of birth, the settings and a greeting preview.

### Job Vacancies (`vacancies.view`: everyone; `vacancies.manage`: HR and the Super Admin only)
- **Who does what:** every role sees the open jobs (`vacancies.view`, given to every role, the company's own roles included; it can be taken away in Roles & features). Only HR and the Super Admin post, edit and delete them (`vacancies.manage`). Like deciding leave, it is kept to HR (`ROLE_ONLY`): no other role, company role (unless it works like HR) or personal grant can hold it, and Roles & features shows it locked as "HR and Super Admin only".
- **A vacancy:** job title, department, branch (or any branch), type (full-time, part-time, contract, internship), openings (1–999), experience, salary (free text, such as "₹18,000 – ₹25,000 a month"), up to 20 skills, the description, how to apply, the last day to apply (optional) and the status: open, on hold or closed.
- **Open, on hold, closed:** people who only view see the open jobs. A job past its last day to apply counts as closed, even while its status is still open. HR and the Super Admin also see those on hold and closed, with a count of each. An open job cannot be given a last day that has passed: move the date, clear it, or close the job.
- **Branches:** while a branch is picked in the topbar switcher, only that branch's jobs and the any-branch jobs are listed.
- **Deleting** marks the vacancy deleted (kept for the audit trail); posting, editing and deleting are in the audit log (`vacancies.create`, `.update`, `.delete`).

## Endpoints (`/api/v1`)

| Method and path | Permission |
|---|---|
| `GET /attendance/today`, `POST /attendance/check-in`, `POST /attendance/check-out` | `attendance.mark` |
| `GET /attendance/settings` | `attendance.mark` |
| `PUT /attendance/settings` | `attendance.manage` |
| `GET /attendance/register?month&userId` (others need view_team/manage; out of scope = 404) | `attendance.mark` |
| `POST /attendance/corrections` | `attendance.manage` |
| `POST /attendance/requests {lat, lng, accuracy?, type? \| date + checkIn?/checkOut?, where?: office\|home\|customer\|other, customerId?, place?, phone?, reason?}` (the reason is optional here, unlike leave, permission and week-off; `office` and `home` need no place; `customer` needs `customerId` or `place`; `customerId` only with `customer`) | `attendance.mark` (`customerId` also needs `customers.view`) |
| `GET /attendance/board?date`, `GET /attendance/team?month`, `GET /attendance/team/export?month` (CSV) | `attendance.view_team` or `attendance.manage` |
| `GET /attendance/overview?month` | `attendance.manage`, and the caller must be the Super Admin (HR and every other login get 403) |
| `GET /leave?scope=mine\|team&status=…\|waiting&month&userId` | `leave.apply`, `leave.approve`, `attendance.view_team` or `attendance.manage` |
| `POST /leave`, `POST /leave/:id/cancel` | `leave.apply` |
| `POST /leave/:id/decide`, `POST /leave/:id/cancel-decide` | `leave.approve` |
| `GET /company-leave?year` | `attendance.mark`, `leave.approve` or `attendance.manage` |
| `POST /company-leave`, `POST /company-leave/:id/cancel` | `attendance.manage` |
| `GET /payroll/my`, `GET /advances/my` | `payroll.self` |
| `GET /payroll/slips/:id` | `payroll.self` (own, finalised) or `payroll.manage` |
| `GET /payroll/employees`, `PUT /payroll/employees/:userId` | `payroll.manage` |
| `GET/PUT /payroll/settings` | `payroll.manage` |
| `GET /payroll/runs`, `POST /payroll/runs {month}`, `GET /payroll/runs/:month` | `payroll.manage` |
| `POST /payroll/runs/:month/finalise`, `/reopen`, `/notify`; `GET /payroll/runs/:month/bank-csv` | `payroll.manage` |
| `GET/POST /payroll/adjustments`, `DELETE /payroll/adjustments/:id` | `payroll.manage` |
| `GET/POST /advances`, `PATCH/DELETE /advances/:id` | `advances.manage` |
| `GET /holidays?year`, `GET /birthdays` | `holidays.view` |
| `POST /holidays`, `POST /holidays/copy`, `PATCH/DELETE /holidays/:id`, `PUT /birthdays/:userId` | `holidays.manage` |
| `POST /holidays/last-saturdays {year, name?, branchId?}` → `{added, skipped, dates}` (400 for a past year; 409 if a month's payroll is finalised) | `holidays.manage` |
| `GET/PUT /birthdays/me` | any signed-in user |
| `GET /birthday-automation` (tiles, today, upcoming, settings, channel readiness), `PUT /birthday-automation/settings`, `GET /birthday-automation/history?status&channel&q&page`, `POST /birthday-automation/history/:id/retry` | `birthdays.manage` |
| `GET /vacancies?state=open\|on_hold\|closed` → `{today, manage, items, counts?}` (people who only view always get the open ones and no counts), `GET /vacancies/:id` (404 for them when the job is not open) | `vacancies.view` |
| `POST /vacancies` (201), `PATCH /vacancies/:id` (the whole vacancy; optional fields left out are cleared), `DELETE /vacancies/:id` (204). 400 for an open job whose last day has passed, or another company's branch | `vacancies.manage` |

Request bodies take money in rupees; responses are in integer paise. Dates are IST `YYYY-MM-DD`, months `YYYY-MM`.

Every mutation emits `changed` with entity `attendance`, `payroll`, `holidays` or `vacancies`. The frontend query keys start with the same words, so open pages refresh.

## Settings

| Key (`getSetting`) | Defaults |
|---|---|
| `attendance.office` | `offices: []`, `geofence: 'flag'`, `selfie: 'optional'`, shift `09:30`–`18:30`, `graceMinutes: 15`, `halfDayHours: 4`, `weeklyOff: [0]` (Sunday), leave types Casual/Sick/Earned (paid) and Unpaid Leave |
| `payroll.rules` | `pfRate: 12`, `pfWageCap: ₹15,000`, `esiRate: 0.75`, `esiLimit: ₹21,000`, PT slabs: ₹0 up to ₹24,999, then ₹200 |

The PT default is only a starting point. Set the slabs of your state.

## Frontend

- `/attendance` (order 220). Tabs depend on permissions:
  - My attendance: everyone.
  - Team today and Team register: `attendance.view_team` or `attendance.manage`.
  - Requests: `leave.approve` to decide; `attendance.view_team` or `attendance.manage` to see them.
  - Overview, Company leave and Settings: `attendance.manage`.
- `/payroll` (order 230). The menu label is **Payroll** with `payroll.manage` and **My Salary** otherwise. Tabs:
  - Monthly payroll, Salary & bank, Bonus & deductions, and PF/ESI/PT: `payroll.manage`.
  - Advances: `advances.manage`.
  - My salary: `payroll.self`.
  - `?slip=<id>` opens a slip; the slip notification links there.
- `/holidays` (order 240): the year list, next holiday, birthdays and the "My birthday" form. Managing the list needs `holidays.manage`, and so does **Last Saturdays off**: it lists the year's remaining last Saturdays (struck through when already an office holiday), with a name and the branch it applies to.

- `/vacancies` (order 248, **Job Vacancies**): the list with search, each job's badges (openings, branch, days left) and its details. With `vacancies.manage`: **Post a vacancy**, the Open / On hold / Closed / All filter with counts, and Edit and Delete in a job's details.

## Demo seed

- **Attendance settings:**
  - One office, "Head office, Anna Salai", radius 200 m.
  - HR profiles with salary for eight people; the admin is left without one to show the "not on payroll" list. Bank details for everyone except one person.
  - Attendance from the 1st of last month to today.
  - Leave requests: approved, unpaid, pending, rejected, a cancellation waiting, and a permission.
  - One company permission for everyone.
- **Payroll:**
  - A bonus and an advance of ₹10,000, recovered at ₹2,500 a month.
  - Last month's payroll run and finalised.
- **Holidays:** this year's and next year's holidays and special days, and every last Saturday as an office holiday (unless that day already is one), seeded before attendance so the demo history treats them as days off. Birthdays are set so that one falls today and one in 3 days.

- **Job vacancies:** six jobs posted by HR across the branches: four open (one with no last day), one on hold and one closed.

## Integration points for other modules

- **Dashboard tiles:**
  - `GET /attendance/board` → `counts` (in, late, not in yet, on leave, absent).
  - `GET /attendance/overview` → `totals.pct`, `pending`.
- **Staff report columns:** `GET /attendance/team?month` → `rows[].summary`, with present, absent, leave, late, hours, pct and lopDays.
- **Pay deductions from other modules** (a fine, stock damage) use `addPayAdjustment(ctx, { userId, month, kind, amount, reason, ref })` from `services/stock.service.js`. Payroll picks them up on the next run; a finalised month rejects them.

## Known limits

- **Shifts:**
  - There is one shift for the whole organization. There are no per-person shifts or rosters.
  - Overnight shifts (check-out after midnight) are not supported.
  - There is no overtime calculation.
- **Job vacancies:** there are no applications or candidate tracking in the CRM; the job says how to apply, and HR handles the rest. Posting a job does not send a notification; the menu and the page show it.
- **Field attendance:** there is no "request attendance" flow for people who work away from the office. Out-of-radius punches are flagged, or blocked in block mode.
- **Leave balances:** there are no leave balances or yearly quotas. Leave types are paid or unpaid only.
- **Payroll scope:**
  - Disabled members are left out of payroll runs.
  - An in-progress month counts the days after today as paid until it is recomputed.
  - PF and ESI are the employee share only; no employer contribution or statutory return files are produced.
  - TDS is a fixed monthly amount entered by hand.
- **Email:** salary slips are sent by email only when SMTP is configured, and the email does not attach a PDF.

## Who is told what

Every notification of this module goes through the central guard (`backend/src/services/notification.service.js`, types in `notification-rules.js`): a login is told only if it is in the same company, is active, is a staff login (never a vendor, distributor or dealer portal login), holds the permission the subject needs at that moment, and covers the record. What each action tells, and to whom:

| Action | Type | Told |
|---|---|---|
| A leave, permission, week-off change or attendance request is sent | `leave.request` | The logins that hold `leave.approve` and cover the applicant (HR, the Super Admin; a role that works like HR only for the people it covers), not the applicant, not who applied for them |
| Request applied for someone | `leave.applied_for_you` | That person |
| Decision, cancellation answer, removal | `leave.approved` / `leave.rejected` / `leave.cancel_decided` / `leave.deleted` | The applicant |
| Special leave or permission given or taken back | `leave.company` / `leave.company_cancelled` | Each person it is given to or taken from; the response counts `notified` |
| Check-in or check-out outside the office (flag mode) | `attendance.outside` | The deciders, as for a request |
| Shift rules changed, attendance corrected | `attendance.rules` / `attendance.corrected` | That person |
| Advance given or changed | `advance.given` / `advance.updated` | The employee |
| Salary slips sent | `payroll.slip` | Each employee, of their own slip |
| Holiday greeting and reminder | `holiday.wish` / `holiday.reminder` | Every active staff login, or the people of the holiday's own branch |
| Birthday | `birthday.wish` / `birthday.today` | The person / every other active staff login |

The live pop-up and the phone or browser push go to the same logins as the notification row: a login the guard refuses gets neither. The HR module's own notices (news, events, feedback and complaints, exits, settlements, assets, documents) are described in `docs/modules/hrms.md`. `backend/tests/notify-hr.test.js` performs each action on the demo company and checks, login by login, who got what.
