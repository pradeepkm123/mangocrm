# Account email: set-password links go straight to the person's own email

When a login is given to someone (a vendor, distributor or dealer portal login, a partner's own staff, a company staff member), or a person asks for a password reset or an email check, the link is **emailed to that person's own address**. The screen says plainly what happened. It never says "sent" unless a mail server accepted the message for that address.

| Part | File |
|---|---|
| The one sender and the resend limit | `backend/src/services/account-mail.js` |
| The words of each message (plain text and html) | `backend/src/services/account-mail-text.js` |
| Where they are used | `backend/src/services/auth.service.js` (`createInvite`, `forgotPassword`, `resendVerification`, `changeEmail`, sign-up) |

## Which channel carries it

`sendAccountMail(tenantId, { to, subject, text, html })` tries, in this order:

1. **The platform's mail**: the server has `SMTP_URL` set (and `MAIL_FROM`). If that server takes the message, it is done (`via: 'platform'`).
2. **The company's own mail**: the organisation relay a company connects in **Mail → Settings** (permission `mail.manage`). It is used when the platform's mail is not set, or did not take the message. It is the relay of the **company the account belongs to**, never another company's, and only when the relay is switched on, has its server and password, and the company's plan still includes Mail (the plan feature that covers the Mail page). The message comes from the relay's address (`via: 'company'`); replies go to the same address.
3. **Neither**: nothing is sent and the answer is `NO_MAIL_CHANNEL`.

It returns `{ delivered, via, reason }`. `via` names the channel that delivered it, and is `null` when nothing did. `reason` is `null` when delivered, otherwise:

| reason | meaning |
|---|---|
| `NO_MAIL_CHANNEL` | no platform mail and no ready company relay |
| `RECIPIENT_REJECTED` | the address is not an address, or a mail server refused it |
| `SEND_FAILED` | a server could not be reached, refused the login, or did not take the message |

It never throws for a delivery problem. Its log lines hold only the company's id, the reason code and the address's domain: never the text, the link, the token or the address.

## How an owner makes it work

- **The platform**: set `SMTP_URL` (for example `smtps://user:password@smtp.example.com`) and `MAIL_FROM` on the server. Every company then gets its account email from the platform's address.
- **One company**: a login with `mail.manage` (the Super Admin) opens **Mail → Settings**, enters the company's SMTP server, and saves. The test there must pass. From then on the company's invitations go from its own address, with no server setting at all.

No SMTP credential is stored in the code or in any file of this repository: the platform sets its own on the server, and each company enters its own in Mail → Settings (kept encrypted).

## What the screens say when nothing is set up

The reply of an invitation, a resend and the other account emails carries the fields below. When `emailReason` is `NO_MAIL_CHANNEL`, the screen says so in plain words and tells the person what to do:

- signed in with `mail.manage`: "Connect your company email in Mail → Settings, then send again";
- otherwise: "Ask your company administrator to connect the company email in Mail → Settings".

Outside production only, a send that did not deliver also returns the set-password link (`devInviteLink`, `devResetLink`, `devVerifyLink`) so the flow can be tried without mail. **In production the link is never in a reply, a log line, an audit row or a notification**: it is only in the email.

## The reply fields

| Field | Meaning |
|---|---|
| `emailDelivered` | `true` only when a mail server accepted the message (as before) |
| `emailVia` | `'platform'`, `'company'`, or `null` |
| `emailReason` | `null`, `'NO_MAIL_CHANNEL'`, `'RECIPIENT_REJECTED'` or `'SEND_FAILED'` |
| `emailTo` | the address, masked (`a***@gmail.com`); never a token |
| `devInviteLink` / `devResetLink` / `devVerifyLink` | as before: non-production only, and only when nothing was delivered |

They are on: create a company login (`POST /users`), the partner logins (`POST /partners/vendor/:id/logins`, `POST /partners/network/:id/logins`, `POST /portal/trade/dealers/:id/logins`, the dealer registration's `login`, `POST /portal/team`), every resend (`POST /users/:id/resend-invite`, `POST /partners/vendor/:id/logins/:userId/invite`, `POST /partners/network/:id/logins/:userId/invite`, `POST /portal/trade/dealers/:id/logins/:userId/invite`, `POST /portal/team/:userId/invite`), `POST /auth/register`, `POST /auth/resend-verification`, and the `emailChange` of `PATCH /users/me`.

`POST /auth/forgot-password` keeps answering the same way whether or not the account exists, so it carries no delivery fields (only `devResetLink` outside production, as before). In production the reply is sent as soon as the account is looked up, before the link is made or the mail is handed to a mail server, so an address with an account does not answer later than one without (a mail server can take seconds); the mail follows, and a failure is logged by its code only. Outside production the reply waits for the mail, because it carries the dev link.

## A mail server that does not answer

Each channel gets at most `MAIL_TIMEOUT_MS` (15 s). A server that accepts the connection and then says nothing counts as a failed channel (`SEND_FAILED`) and the next channel is tried, so a request that emails a person ends within about twice that, never minutes. An invitation to a partner whose portal access is switched off, or to a login that is switched off, answers `409` and sends nothing.

## The message

Plain text and html, with the company's name in the subject (`Set your password for <Company> partner portal`, `Set your password for <Company>`, `Reset your password for <Company>`), who the login is for, one button, the link again as plain text under it, how long it works and that it works once, and "If you were not expecting this, ignore this email". An invitation lasts **72 hours**, a reset **1 hour**, an email check **48 hours**; each link works once. The partner portal wording says what the partner can see (orders, bills, payments and statement). Every inserted value is escaped in the html. There is no picture, no tracking, no attachment and no password.

## The last send is kept

`User.lastInviteMail` holds `{ at, delivered, via, reason }` of the last invitation email of a login (no token, no link, no address). It is written after each attempt and cleared when the person sets their password. It is returned as `lastInviteMail` (or `null`) on every list that shows logins: the company team list (`GET /users`), Usernames & passwords (`GET /users/logins`), a vendor's or a network partner's portal logins (`GET /partners/vendor/:id`, `GET /partners/network/:id`, a distributor's dealer logins) and the portal team (`GET /portal/team`).

## Resending is limited

So that an address cannot be mail-bombed by pressing **Send again**, one login gets at most **1 invitation email a minute and 5 in 24 hours** (`INVITE_MAIL_GAP_MS`, `INVITE_MAIL_PER_DAY`, the first invitation counts). A send that reached no mail server at all (`NO_MAIL_CHANNEL`: nothing is set up) gives its place back (`releaseInviteSlot`), so pressing **Send again** while email is not set up never uses up the allowance and never keeps a login from being emailed once the company's mail is connected. A faster resend answers `429 RATE_LIMITED` ("An invitation was sent a moment ago. Wait a minute and try again") before any link is made. The place is taken in one atomic write, so two presses at the same moment send one email. A resend for someone who already set their password answers a plain `409`. The moments are kept on the login (`inviteMailTimes`, never sent to a screen) and dropped when the password is set.

## Audit

Each invitation attempt writes an audit row `auth.invite_mail`: who pressed, for which login (`entityId`), and `changes: { delivered, via, reason }`. It holds no address and no link.

## Not covered here

- The salary slip email (`hr/payroll.service.js`) and the HR document email with a PDF attached (`hrms/documents.js`) still go through the platform's mail only (`SMTP_URL`): their reply contract (`SMTP_NOT_CONFIGURED`) is used by the HR screens, and the company relay cannot attach a file.
- The customer-pages sign-in code (`mypages/auth.js`) already prefers the company relay, then the platform's mail.
- The platform's own payment receipt (`subscription/service.js`) is the platform's mail by design.

## Can this company email an invitation now?

`GET /api/v1/account-mail/status` (module `modules/account-mail`) answers `{ canEmail: boolean, via: 'platform' | 'company' | null }` and nothing else: no host, user name, address or password. It follows the sender's own order (the platform's mail first, then the company's own relay, ready only when switched on, with its server and password, and with Mail in the plan), for the caller's own company. It needs one of `team.create`, `vendors.edit` or `customers.view` (the permissions behind the invitation routes). A partner's portal login may read the same answer from `GET /api/v1/portal/account-mail/status` when its role holds `users.manage` or `selling.manage` (the screens that give a login). The screens ask it when a dialog that gives a login opens, and show a calm notice ("Email is not set up yet, so the invitation will not be emailed") when `canEmail` is false; it never blocks the button.
