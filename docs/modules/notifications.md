# Notifications: each login is told only what is meant for that login

Backend: `backend/src/services/notification.service.js` (the helpers), `notification-rules.js` (the registry), `notification-guard.js` (the checks), `backend/src/realtime/` (live events). Frontend: `lib/socket.ts`, `lib/pwa.ts`, `features/auth/session.ts`, `components/layout/Notifications.tsx`. Tests: `backend/tests/notification-rules.test.js`, `backend/tests/notification-guard.test.js`.

## The rule

A notification (the bell list, the unread count, the live pop-up, a browser push, an Android push) is stored for, counted for and delivered to **one login**, and only a login that passes every check below at the moment it is sent.

1. **Same company.** The login belongs to the company the notice is for. Another company's login never gets a row, even with a known id.
2. **Active account.** Not switched off, not removed, not an invitation nobody accepted, not a leaver whose exit is closed (closing an exit switches the login off), and for a partner's portal login the partner itself is active.
3. **The right kind of account.** A notice type is for staff logins, for vendor / distributor / dealer portal logins, or for both. A portal login is never told a staff notice and a staff login is never told a portal notice. End customers are not logins (see below).
4. **Holds the permission now, and is inside the scope.** The permission is read when the notice is sent, not when the list of people was made, so a role edited a minute ago applies. A branch notice goes to the people of that branch (and the roles that cover every branch). A notice about someone's record goes to the roles whose scope covers that record.
5. **The link and the text are for it.** A link opens a page that kind of login may open. For an ordinary type a link the login may not open is removed and the text stays. For a strict type (HR, partner, anything private) nothing at all is sent when the page is not one it may open, because the text is only for the people who may open the page.

The bell is also filtered when it is read: a notice already stored for a login that has since lost the permission (or changed to another kind of account) is neither listed nor counted. A notice whose link goes to a page the login can no longer open (a Mango rule's "Supplier bill due" after the login lost the billing desk) is left out too, so the amounts and names behind that page are not read in the bell (`hiddenLinksFor`). Marking read is always by the login's own id.

### The HR rule

Only **HR** (the `hr` role and roles that work like it) and the **Super Admin** get the HR module's administrative notices: resignations, clearance, settlements, asset returns, new feedback or complaint tickets, and so on (`hr: 'admin'`, needs `hrms.manage`, which only those roles can hold). An ordinary employee gets only company news, event invitations and reminders, a document that was made for them, and the updates of their **own** feedback or complaint ticket (`hr: 'employee'`, needs `hrms.self`). Vendors, distributors, dealers and customers get none of the HR module's notices. An unregistered `hrms.*` type is treated as an HR-administrator notice, so a new HR type can never leak to everyone. Phones are given a generic "HR update" line for every `hrms.*` notice (`push/index.js phoneNotice`), and the pop-up and browser push of exit and settlement notices carry only the title.

## The registry: `notification-rules.js`

`RULES` maps every notice `type` to its rule. It is the one place that says who a type is for.

| Field | Meaning |
|---|---|
| `audience` | `['staff']`, `['partner']` or `['staff', 'partner']`. `customer` exists for types that are sent to end customers outside `notify()`; through `notify()` such a type reaches nobody. |
| `needs` | Permissions, any one of which the login must hold (staff). Usually the permission of the page the notice links to. The notice itself may carry `needs` to replace it (`notifyPerm` does: the permission it picked the people by). |
| `partnerNeeds` | The same for a portal login, by its role inside its partner (`money.view`, `orders.view`...). The business administrator holds all of them. |
| `strict` | Send nothing when the login may not open the link. |
| `hr` | `'admin'` or `'employee'`, see the HR rule. |

Types for both kinds: `partner` and a dealer's `partner.order`, `partner.return`, `partner.shortage` and `partner.claim`, which go to its distributor's portal logins (a link into the portal), or to the company's staff when it buys from the company (a link into the CRM). They are strict, so a login is sent the text only with a link its own kind may open.

A link is judged by its path: `STAFF_PAGES` and `PORTAL_PAGES` list the permissions each page needs (taken from the frontend routes). Only an address inside the app counts as a link; `https://...`, `//host` and backslashes are never links.

Types whose name is built from a value (`leave.${decision}`) are listed by `COMPUTED`. An unregistered type **fails safe**: it goes only to a staff login named by the caller, never to a portal login; an unregistered `hrms.*` type only to HR. The guard logs a warning once per type, and `notification-rules.test.js` scans the source and fails when a `type:` literal of a notice is not in the registry, so a new type cannot be forgotten.

### Adding a notice type

1. Add one line to `RULES`: `'area.thing': s('the.page.permission')` for staff, `p()` for a portal login, `hrAdmin()` / `hrEmployee()` for HR.
2. Send it with `notify` / `notifyMany` / `notifyPerm`. Pass `branchId` when the notice is about one branch, `ownerId` when it is about one person's record, and `needs` only when the permission is different from the type's.
3. Link to a page the type's audience can open. If the link is a new page, add it to `STAFF_PAGES` or `PORTAL_PAGES`.
4. Run `npx vitest run tests/notification-rules.test.js`.

## The helpers: `notification.service.js`

| Function | Use |
|---|---|
| `notify(tenantId, userId, notice)` | One login. Returns the stored notification, or `null` when the guard refused (nothing is stored, emitted or pushed). |
| `notifyMany(tenantId, userIds, notice)` | Many logins: one guard decision for the lot (four queries, not one per person), one row each, one live event each. Returns the stored rows. |
| `notifyPerm(ctx, perm, notice, { exclude, branchId, limit = 50 })` | Everyone who holds `perm` in the company (the branch), except `exclude`. The permission is checked again when sending. |
| `recipientsWithPerm(who, perm, { branchId, exclude, audience, partnerId, limit })` | The one way to pick "everyone who holds a permission": `[{ _id, name }]`, active only. `audience: 'partner'` picks portal logins by their role inside their partner (of one partner with `partnerId`). `usersWithPerm` (service operations) and `staffWith` (partners) are this helper. |
| `judge(tenantId, userIds, notice)` | The decision itself (its reads run as the notice's company, so it also works inside another company's request, e.g. a renewal request telling the platform owners), a `Map` of id to `{ ok, link, stripped }` or `{ ok: false, reason }` (`no_type`, `audience`, `no_user`, `inactive`, `wrong_kind`, `permission`, `branch`, `owner`, `partner_inactive`, `link`). Refusals are logged by reason and count only. |
| `hiddenTypesFor(ctx)` | The types the bell must not show a login now. |
| `hiddenLinksFor(ctx)` | A pattern of the links of pages the login may not open now (from the page tables of the registry); the bell leaves out the rows that carry one. |
| `onNotify(fn)` | Delivery hooks (web push, phone push). They run only for a notice the guard let through. |
| `onLoginEnded(fn)` / `loginEnded(tenantId, userId)` | Called when a login is switched off or removed: its browsers and phones are forgotten (`PushSubscription`, `PushDevice` rows deleted). |

`pushToUser` and `nativePushToUser` (the test button) check that the login still exists and is active before they send.

### Writes that do not go through `notify()`

Only `notify()` / `notifyMany()` create `Notification` rows. The exceptions, on purpose:

- **Seeds and demo scripts** (`modules/notifications/seed.js`, `scripts/demo-kit.js`, `scripts/demo-owner.js`) write rows directly for demo logins that they have just created.
- **End customers** are not logins. Their notices are `CustomerNotice` rows (`modules/mypages/service.js notice()`), keyed by the customer record, read only by that customer's own portal token.
- **Personal refreshes** (`emitToUser(... 'changed', { entity: 'chat' | 'guide' | 'notes' | 'hrms' })` and `ai.activity`) go to one login's own room. `mango.approvals` goes to the settings managers' room.

## Live events: `backend/src/realtime/`

Rooms: `u:<userId>` (personal), `t:<tenantId>` (every staff login), `a:<tenantId>` (settings managers), `p:<tenantId>:<permission>` (every login that holds that permission). A portal login joins `u:` only.

- `emitToUser(userId, event, payload)`: one login. Notifications use this.
- `emitToTenant(tenantId, 'changed', { entity })`: a **gated** entity goes to the permission rooms of `entities.js` (`emitToPerm`), an open entity to the company. An entity that is not classified goes to the company and logs a warning; the test fails until it is classified.
- `emitToPerm(tenantId, perms, event, payload)`: the logins that hold any one of `perms` now.

Gated entities (any one of the permissions in `realtime/entities.js`): billing, products, vendors, payment-checks, collections, actions, payroll, attendance, holidays, birthdays, vacancies, hrms, lead, customer, customer-requests, leadlists, calls, aicalls, field, outreach, whatsapp, mail, conversations, partners, pricing, pricelist, service, service-config, materials, warranty, warehouses, project, task. Open to every staff login: people, org, objectives. To add an entity, classify it in that file.

Open sockets follow the login. A role, features, branch or status change calls `refreshUserSockets` / `refreshTenantSockets` (`team.service`, `roles.service`), which moves the socket to the rooms the login now has, and closes it when the login may no longer connect. `disconnectUserSockets` closes a login's sockets when it is switched off, removed, its password is reset, all its sessions are ended or its partner is switched off; `disconnectTenantSockets` closes a company's (suspended or deleted). A refused socket cannot reconnect: the handshake builds the login's context the same way every request does.

## Shared devices

A browser or phone belongs to one login at a time.

- **Sign-out** (the menu, "sign out everywhere", a session the server no longer accepts, account deletion): the live connection is closed (a closed connection never shows a pop-up again), the whole query cache is emptied, the pop-ups still on the screen and the queue of "New request" pop-ups are dropped (`lib/socket.ts` and `components/layout/request-alerts.ts` watch the sign-in state), the browser's push subscription and the phone's Firebase token are removed from the login (`beforeSignOut`), and what that login's notices left in the browser's notification tray or the phone's notification shade is cleared with them.
- **Sign-in**: the cache is emptied first (`features/auth/session.ts`), the socket opens with the new login's token (a reconnect asks for the current token), and a browser that already allows notifications is subscribed for the new login (`syncWebPush`; the Android app does the same in `NativeBridge`). A subscription or token that still belongs to another login moves to the last one that signed in (`/push/subscribe`, `/push/native`). When it cannot be handed over (the server or the connection failed, or the new login is a partner's portal login, which holds no device), the page lets go of it on its own side (`releaseBrowser` in `lib/pwa.ts`, `dropThisPhone` in `lib/native.ts`): the push service or Firebase then answers "gone" to whatever is still sent for the login before, and the server forgets the device, so that login's notices do not keep arriving on a screen someone else is signed in on. Someone who turned alerts off in Profile is not switched on again by a sign-in.
- **Whose device it is:** the page remembers which login holds this browser's subscription (`push:web:user`, `lib/pwa.ts`) and this phone's token (`app:pushUser`, `lib/native.ts`). Every end of a session clears that, a session the server ended too (an account switched off, "sign out everywhere"), so the same login signing in again is registered afresh; Profile says "On" only for the login that holds the device. "Turn off" in Profile is kept per browser (`push:web:off`) and per phone (`app:pushOff`): it stays off for whoever signs in next, until someone turns it on.
- **Live connection:** a handshake refused as `unauthorized` (the token ran out while the connection was down) asks for a fresh token and connects once more, at most once in 30 seconds. When a notice arrives while the bell's first list is still on its way, the bell asks again once that list lands without it (`refreshBell`), so the pop-up and the bell agree.
- **A second tab:** the refresh cookie belongs to the browser, not to the tab. A tab that refreshes and is handed another login (someone signed in as another person in a second tab) does not carry on as them: it drops what it loaded and reloads into the login the browser holds (`lib/api.ts`).
- **Customer pages:** an end customer's page (`/my/...`, the service report `/r/...`, the offer `/c/...`) starts no session: a browser that a staff or partner login used last is not signed back in behind the customer's screen (`App.tsx`).
- **Partner portal logins** have their own bell in the portal, and the portal never lists a staff notice. Browser push and phone push are not theirs: `/push/*` answers 403 for a portal login, so neither the browser nor the Android app registers a device for one, the bell offers no "turn on alerts" banner to one (it makes no `/push/*` request), and signing in as one on a device a staff login left registered lets that registration go (see Sign-in above).
- **Limit:** when a session ends without a working sign-in (it expired, the server refused the refresh) the browser cannot tell the server to forget its push subscription. It stays with the login that had it until someone signs in on that browser (it moves to them, or, for a partner's portal login or a hand-over that failed, the page lets it go) or the push service reports it gone. It is still only that login's own notices. When the server itself ends the login (switched off, removed, "sign out everywhere", a password reset by the Super Admin or by the emailed link) it forgets that login's browsers and phones (`loginEnded`) and closes its open connections.

## Tests

- `notification-rules.test.js`: registry shape and real permissions, portal and company kinds, the HR rule set, fail-safe types, the source scan (every notice type in the code is registered, every `changed` entity is classified), link helpers.
- `notification-guard.test.js`: another company, switched-off, removed, invited and closed-leaver logins, partner and staff kinds, end-customer types, permission removed after the list was made, branch and owner scope, links, unknown types, nothing sent for a refusal, the HR rule, Old Data notices, the permission pickers, devices forgotten, partner roles, per-login bell and read marks; and over a real socket: the rooms of each kind of login, gated `changed` events, a role or features change moving an open socket, a switched-off login or partner closing theirs.
- `notification-closed-links.test.js`: the pattern built from the page tables (longest start wins, a page still held inside a closed one stays open, the portal table the same way) and, through the bell, a Mango rule notice leaving the list and the count when its login loses the billing desk and returning with it, a notice with no link staying.
- `push-devices.test.js`: one browser endpoint belongs to one login at a time (the last to sign in holds it, a notice goes to that login's browsers only, only the holder can take it off, none is kept when push is not set up); "sign out everywhere", a password reset by the Super Admin and a reset by the emailed link forget the devices of that login and of no other, and the emailed-link reset closes the open connection; a partner portal login is refused every `/push/*` route, cannot take a browser a staff login holds, and its own notices stay in its bell and go to no device. The push service itself is stood in for.
- `frontend/e2e/notifications-login.spec.ts` (the screens and the devices, with a real browser; `e2e/push-stubs.ts` and `e2e/push-provider-env.mjs` for the push tests): two browsers at once and one tab with three sign-ins (bell rows, counts, pop-ups, live connections and cached lists are the signed-in login's own; the connection of the login that left is closed and the next one connects with its own token); bell actions (open a row, mark all read) change the signed-in login's notices only; a notice that lands while the bell's first list is on its way; the HR rule on the screens (and a recorded resignation reaches HR alone, as a pop-up with its title only, the person and case being read in the bell); bell links and the "not for you" page (and a row whose record moved to someone else: the page says it could not load and shows nothing of the record); partner portal bells; customer pages start no session; a session that ended on the server closes its live connection and leaves no "New request" pop-up, bell row or count for the next login; a second tab signing in as another login; an expired handshake; web push and Android push (sign-out hands the device back, sign-in hands it to the next login, a session the server ended does not leave the device unregistered for the same login signing in again, what a person turned off stays off, a partner login gets none and, signing in where a staff login left the browser or the phone registered, lets it go so the staff login stops hearing there, a failed hand-over leaves no subscription behind); the bell at 1440 light and 390 dark for a staff and a partner login; the newer kinds (a vendor's changed invoice details to the logins that edit vendors, a credit request and its answer, a partner's bill falling due to the logins of that partner), a right lost while signed in (live notices stop at once, old ones leave the bell), a Mango notice whose page was lost leaving the bell, "Mark all read" reachable with the keyboard and 36 px tall on a phone, and a tap on a notice opening its page without waiting for the read mark. Pop-ups last about four seconds, so the tests read them from a log that samples the toasts on the screen every 40 ms (a busy machine cannot make a test miss one, and "no pop-up of that login" is checked against the whole log, not one moment). The push tests need the backend started from a shell that ran `eval "$(node e2e/push-provider-env.mjs)"`: throwaway VAPID and Firebase keys and a local stand-in for each push service (never a real provider); without them those tests are skipped and say why. The file runs in Playwright's full Chromium (`channel: 'chromium'`, the new headless mode), because the default headless shell refuses every notification permission. On a machine whose antivirus or proxy re-signs local TLS traffic, `push-provider-env.mjs` notices and tells the test backend not to verify the local stand-in's certificate (`NODE_TLS_REJECT_UNAUTHORIZED=0`, test backend only).
- `frontend/e2e/notifications-login-wise.spec.ts`: a lead given to Sales staff is told to that login alone, live and in the bell; a login that may not read leads (Support staff) and a vendor's portal login do not even hear that a lead changed; taking the permission away takes the notice out of the bell; the next login on the same browser starts from nothing; switching a login off closes its open connection, and a login that is off is told nothing meanwhile (nor what it missed when it is switched on again); a permission given while the page is open is heard at once on the same connection, and not before; a confidential complaint is told to the Super Admin alone and its words reach nobody, not even as a pop-up; the row in the bell opens a page the login may open (a lead for Sales, a purchase order for a vendor).
