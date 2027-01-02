# Dashboard layout: the Super Admin arranges their own dashboard

One backend module and the dashboard screen that reads it:

| Part | Folder | Plan feature |
|---|---|---|
| Saving, reading and resetting one person's arrangement | `backend/src/modules/dashlayout/` | none |
| The dashboard, its Customize mode and the widget list | `frontend/src/features/dashboard/` (`layout/`) | same as the dashboard |

## What it is

The dashboard shows a lot. The Super Admin (the role with key `tenant_admin`, and only that role) can arrange their own: hide or show each widget, put them in the order they want, and choose how wide each one is on a 12-column grid. The arrangement is saved **per person on the server**, so it follows them to any device and is the same after a reload.

The backend holds only the arrangement. It never decides what the dashboard contains:

- **The screen owns the widgets and their ids.** The backend keeps no list of them, so the backend and the screen cannot drift apart. An id the screen does not know (a widget that was removed, or a newer build's) is ignored there; a widget the screen has and the layout does not list is shown at the end with its default width.
- **A layout gives access to nothing.** It only hides, orders and sizes. What a person may see is still decided by their role, their plan and the data the server returns for the widget, exactly as before.
- **Numbers are not in it.** Every figure still comes from the server when the widget is drawn.

## The contract

All three routes are under `/api/v1`, need a signed-in person, and need the `dashboard.view` permission (the Super Admin always has it). `PUT` and `DELETE` are for the Super Admin only.

### `GET /dashboard/layout`

```json
{ "data": { "layout": null, "canCustomize": true } }
```

```json
{ "data": {
  "layout": {
    "version": 1,
    "widgets": [ { "id": "welcome", "hidden": false, "span": 12 }, { "id": "today.plan", "hidden": false, "span": 6 } ],
    "updatedAt": "2027-01-01T06:05:12.431Z"
  },
  "canCustomize": true
} }
```

- `layout` is `null` when nothing is saved (show the default dashboard).
- `canCustomize` is `true` only for the Super Admin. For **everyone else `layout` is always `null` and `canCustomize` is `false`**: nobody else has a layout, and the server does not even read the table for them, so a row that should not exist (one put in by hand, or the row of a Super Admin who was later made an ordinary member) is never returned.
- `widgets` is in the order the person chose. `span` is the number of columns out of 12: `12` full width, `9` three quarters, `8` two thirds, `6` half, `4` one third, `3` one quarter, `2` one sixth.
- `updatedAt` is the server's time of the last save.

### `PUT /dashboard/layout` (Super Admin only)

```json
{ "widgets": [ { "id": "welcome", "hidden": false, "span": 12 }, { "id": "today.plan", "hidden": true, "span": 6 } ] }
```

Answers `{ "data": { "layout": { "version": 1, "widgets": [...], "updatedAt": "..." } } }`. It **replaces** the person's layout (one row each, created by the first save). The last write wins. Saving the same arrangement again is still a save and gives a new `updatedAt`.

### `DELETE /dashboard/layout` (Super Admin only)

Answers `{ "data": { "layout": null } }`: back to the default. The row is deleted, and deleting when there is none is the same answer.

### What is checked (structure only)

| Rule | Detail |
|---|---|
| `widgets` | a list of 1 to 80 entries |
| `id` | text matching `^[a-z0-9][a-z0-9._-]{0,47}$` (1 to 48 characters: lower-case letters, digits, dot, dash, underscore; not starting with a dot, dash or underscore) |
| duplicates | no two entries with the same `id` |
| `hidden` | `true` or `false` (not text, not a number) |
| `span` | the number 2, 3, 4, 6, 8, 9 or 12 (not text such as `"6"`) |
| other keys | refused, on the body and on every entry (`userId`, `tenantId`, `updatedAt`, `version`, `title`...): nothing in the body can say whose layout it is or what time it was saved |
| size | a body of more than 16 KB is refused with 413 (the largest valid layout is about 6 KB) |

### Answers

| Status | When |
|---|---|
| 200 | done |
| 400 `BAD_REQUEST` | the layout is not well formed. `error.message` says which entry and what is wrong in plain words, for example `Widget 2: the width (span) must be one of 2, 3, 4, 6, 8, 9 or 12 columns` or `Widget 3: this id is already used by an earlier widget`. It never repeats what was sent. Show it as it is. Nothing is stored, and the saved layout stays as it was |
| 401 | no session |
| 403 | `PUT` or `DELETE` by anyone but the Super Admin (`Only the Super Admin can customize the dashboard`, said before the body is looked at, so an invalid body from someone else is still a 403); `GET` by someone without the Dashboard menu (`Missing permission: dashboard.view`); a vendor, distributor or dealer portal login |
| 413 | the body is too large (16 KB here, 1 MB for the whole API) |

A refused layout is 400 here, not the 422 `VALIDATION_ERROR` of form routes, because the screen has nothing to highlight: it shows one sentence.

## Storage

One row per person in the collection `dashboardlayouts` (model `DashboardLayout`, `backend/src/modules/dashlayout/model.js`):

| Field | Meaning |
|---|---|
| `tenantId`, `userId` | the company and the person; together unique (one document each, created by an upsert) |
| `version` | the layout format, `1` |
| `widgets` | `[{ id, hidden, span }]`, in order |
| `createdAt`, `updatedAt` | set by the server |

**Why its own collection and not a field on the user.** The user document is read on almost every request and is the profile the screens keep (`/auth/me`); a layout is up to a few kilobytes that only the dashboard needs, and a field there would ride along with everything that reads or copies a user (the team list, exports, sign-in). A separate row is read only by the dashboard route, is easy to inspect and delete by itself, and leaves the user model alone. The cost is that the places that remove a person's data must know about it, which is listed below.

**Not soft-deleted.** The tenant plugin applies (every query is held to the company; another company's row is refused by the database layer). The soft-delete plugin does not: a reset deletes the row, because an arrangement has no history worth keeping and nothing of it should stay behind after the person resets or leaves.

**No audit row.** A layout is a personal preference that changes nothing in the company's records, so nothing is written to the audit log (and no notification is sent).

## Who can never see or change it

- The Super Admin reads and writes only their own row: the row is found by the signed-in person's id and company taken from the session, never from the request.
- Two Super Admins of one company have separate layouts. Another company's Super Admin never sees or changes them.
- A manager, sales, finance, HR or support staff login, a company's own role that works like an admin role, and a person who was personally granted every feature: all refused for `PUT` and `DELETE`, and `GET` gives them `layout: null`, `canCustomize: false`.
- A portal login of a vendor, distributor or dealer does not reach the route at all (the portal is closed to every route but its own).
- A Super Admin who is made an ordinary member is treated as any ordinary member from that moment: nothing returned, nothing changed. Their row is not removed by the role change; it waits, and is returned again if they become a Super Admin again. It is removed when the person's account is deleted.

## Backup, account deletion and the company

- **Company backup** (`GET /backup/download`): the table is in the ZIP as `data/dashboardlayouts.json` like every other table of the company, and a restore (`mongoimport --jsonArray` of that file) brings the layouts back. Because a layout is personal, a backup made by someone who is not the Super Admin holds an empty table (`backupFilters` of the module); the Super Admin's backup holds every Super Admin's layout of the company.
- **Delete my account** and **Delete old data > All staff logins** (`modules/data`): the person's layout is deleted with the account.
- **Delete the organization** (after the 30 days): every table of the company is swept, this one included.
- **Personal data export:** the app has no "download my data" route today. If one is added, it should include this row (the person's own layout) and nobody else's.
- `/auth/me` and the user document do not carry the layout.

## What it does not do

- It does not decide which widgets exist, what they are called, or what they may show. That is the dashboard screen's (`frontend/src/features/dashboard/`).
- It does not keep a layout for anyone but the Super Admin. Widening it to other roles later is a change to `isSuperAdmin` in `service.js` (the three routes, the read and the backup filter all ask it); the row and the contract already fit a person of any role.
- It does not merge two devices' edits: the last save wins. `updatedAt` is returned so a screen can show when the saved layout was made.
- It does not version or keep a history of layouts, and does not share a layout between people.
- It does not throttle saves beyond the API's normal limits (600 requests a minute per address, 1,200 for a signed-in person).

## Review (second, independent: correctness, security, privacy, truthfulness)

Read line by line, then tried to break with real requests and a real browser.

**Found and fixed**

- **The screen drew from whatever the server sent.** A layout with `null` among its entries, or `widgets` that was an object, threw in `resolve()` and the error boundary replaced the page (`TypeError: Cannot read properties of null (reading 'hidden')`, proved in a browser). A width outside the seven gave the class `col-span-12 undefined`, and `hidden: "true"` hid the widget. The server never sends these (it validates before it stores), so this only matters for an answer that is not the server's own (a proxy, an older or newer build), but a dashboard must not go white for it. `cleanEntries()` in `layout/merge.ts` now reads the answer: an entry that is not a well formed `{ id, hidden, span }` is left out (its widget takes its standard place and width), the first of a repeated id wins, at most 80 are read, and a body that is not a list is the same as nothing saved. What Save sends is therefore always well formed (an old entry with width 5 is no longer carried along and refused with a 400).
- **`data: null` left the Super Admin on the loading skeleton for good** (`waiting` was `!q.data && !q.isError`). It is now `q.isPending`: the standard dashboard appears, without Customize.
- **Customize never said the arrangement is personal.** The words under the bar now say it is saved for this login only, that nobody else's dashboard changes, and that hiding a widget deletes no data and changes no figure. The line about phones and tablets now says small figures sit two or three to a row (they do not simply stack).
- **A test gap: showing a widget the person may not have was not caught.** The role checks (manager, finance, hr, staff, sales) only compared the order of the widgets they share with the Super Admin, so a change that ignored each widget's `access` rule still passed. They now also assert, from the permissions the server reports, that nothing is drawn without its permission (to-do widgets, service desk, attendance strip, customer figures, network figures, the Finance money position).

**Tried and held** (the layout tests in `backend/tests/dashboard-layout.test.js` and `frontend/e2e/dashboard-customize.spec.ts` hold most of these; the ones they do not, such as the gzip body, the size edges and the 30 saves at once, were run as one-off probes and found nothing to fix): every role, a partner login and no login on GET, PUT and DELETE; another company's token; `userId`, `tenantId`, `_id`, `updatedAt`, `version` in the body or the query string; `__proto__`, `constructor` and `prototype` keys at the top and in entries; `{"$ne": 1}` as an id or a list; 80 entries of 48 characters; ids with a trailing line break, a zero byte, a zero-width space, a full-width letter or a right-to-left override; a gzip body larger than the limit, a body of 16 KB and of 16 KB plus one; 30 saves and a reset at the same moment (one row, every answer 200); a demoted Super Admin (nothing read, nothing written, the row waits); the backup of a Super Admin and of someone else; account deletion; the layout request never made for anyone else; the layout never leaks from one sign-in to the next in the same tab (the key holds the person's id and every sign-in clears the cache); a hidden widget's own requests (attendance board, partner network, customer figures, service desk) are not made. The dashboard endpoint and `/auth/me` do not read the layout at all.

**Mutations** (each broke a rule, a test failed, the code was put back byte for byte): the Sales admin (the demo manager) counted as Super Admin, no span check, no Super Admin check on DELETE, `read()` answering anyone, the backup filter giving every layout to everyone, a hidden widget still asked for its figures, a widget shown to someone without its permission. (Counting a role key that no account has, such as `sales_manager`, as Super Admin changes nothing, so that one is not a mutation.)

**Left open**

- A Super Admin's backup holds every Super Admin's layout of the company, and the layout row of a Super Admin removed from the Team page stays (the person is only marked removed and can be brought back; the row is erased with the account on Delete my account and All staff logins). Both are preferences with nothing sensitive in them.
- A widget that draws nothing (Next call or meeting with no meeting today) still counts as shown, so hiding everything else leaves a blank page in view mode without the "everything is hidden" message. It is one widget and harmless.
- For the Super Admin the dashboard waits for the saved arrangement (one round trip) before it draws or asks for anything, so that a hidden widget never fetches. Everyone else is not delayed.
