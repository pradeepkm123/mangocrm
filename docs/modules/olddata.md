# Old Data: send in the company's old papers and spreadsheets

Backend: `backend/src/modules/olddata/`. Plan feature: `billing` (402 without it). The screens are built from the contract below.

## What it is

A company starting on MangoFlo has years of paper behind it: payment receipts, invoices, customer and vendor details, ledgers. Every **staff** login can send these in as PDF, Excel, CSV, Word, plain text or a picture. Only **Finance** and the **Super Admin** receive and handle them.

| Who | Permission | What they can do |
|---|---|---|
| Every staff login (Sales, Support, HR, Finance, Admin staff, company roles made with it...) | `olddata.upload` | Send files in. See only their own uploads and where each stands. Withdraw one while it is still `received`. They can never read a file back or see what it became. |
| Finance and the Super Admin (role keys `finance` and `tenant_admin`, and company roles that work like Finance) | `olddata.manage` | The inbox, open a file (audited), return an upload with a reason, file a paper in the archive with typed details, read a spreadsheet into the system, the register of old records, undo an import, delete an upload. |
| Vendor, distributor and dealer logins | none | Nothing. Every `/old-data` route answers 404 `Route not found` for them, and `POST /files` with the purpose `olddata.file` is 403. |
| Customers (portal tokens) | none | Their token is not a staff login: 401 on every route. |

`olddata.manage` cannot be given by the Roles or Team pages (`ROLE_ONLY`): the label there reads "Finance and Super Admin only". `olddata.upload` is given to every staff role at permission version 19 (new companies get it with their roles; existing ones get it once, by the permission migration). A company role created from an explicit list of permissions after that holds `olddata.upload` only if the list has it.

## What a person can send

What it is about (`kind`): `receipt` (Payment receipt), `invoice` (Invoice), `customer` (Customer details), `vendor` (Vendor details), `ledger` (Ledger), `other`.

Accepted files: PDF; Excel `.xlsx` `.xlsm` `.xls`; CSV; ODS; Word `.doc` `.docx`; plain text `.txt`; pictures `.jpg` `.jpeg` `.png` `.gif` `.webp` `.bmp` `.tif` `.tiff` `.heic` `.heif`. The real type is read from the file's first bytes, not from its name or the browser's word for it: a PDF renamed `.jpg` is refused, a zip renamed `.xlsx` that holds no workbook is refused, a text renamed `.txt` or `.csv` that is really a web page or markup is refused (UTF-8 or UTF-16 either way round), and a `.xlsx`, `.docx` or `.ods` that carries macros (a VBA project, Excel 4.0 macro sheets, OpenDocument Basic or scripts) is refused: only `.xlsm` is the macro-carrying Excel kind, and even that is never opened or run by the server. Web pages and scripts (`.html`, `.svg`, `.js`), programs (`.exe`, `.bat`, `.sh`, `.dll`) and archives (`.zip`, `.rar`, `.7z`) are never accepted.

Limits: **10 MB a file** (the smaller of 25 MB and the app's own upload limit, `MAX_FILE_BYTES`, which every other upload obeys; it is returned by `GET /old-data/meta` as `limits.fileBytes`), **20 files in one upload**, 500 files and 2 GB per person per 24 hours, 40 files and 400 MB waiting (sent to the server but not yet in an upload) per person.

### What it does NOT do

- **No OCR and no AI reading.** A PDF or a picture is never read. It is **filed**: Finance types the date, party, amount and reference, and those make it searchable in the archive.
- **No virus scanner.** The format allow-list, the real-type check, the size limits, the `attachment` download and `nosniff` are the protection. Files are opened in the person's own viewer, never inside the app's page.
- **Old `.xls` and `.ods` spreadsheets, password-protected workbooks and damaged workbooks are filed, not read.** The server reads `.xlsx`, `.xlsm` and `.csv` only. For the others the file says why (`readError`), and the fix is stated: open it, save as `.xlsx` or `.csv`, send that.
- **The register of old records never changes the live books.** No live invoice, payment, stock level, GST filing, customer balance or account is created or changed by it.
- **Customers and vendors read into the live books are not undone from here** (`409 OLDDATA_NOT_UNDOABLE`): they are changed or removed on the Customers and Vendors pages. Register imports are undone as a whole batch.

## How a spreadsheet is read

Only when the upload's `kind` says what it is:

| Upload kind | Spreadsheet (`.xlsx` `.xlsm` `.csv`) goes to | Effect |
|---|---|---|
| `customer` | the live **Customers** through the Billing import engine (`billing-plus/csv.js`: the same rules, the same column names, the same duplicate handling as the Customers import) | creates (and with `update: true` updates) customers |
| `vendor` | the live **Vendors**, same engine | creates / updates vendors |
| `invoice`, `receipt`, `ledger` | the read-only **register of old records** (`LegacyRecord`) | stores rows; nothing else changes |
| `other` | not read (`422 OLDDATA_NOT_IMPORTABLE`); file it as a document | none |

Three steps. The first two store nothing:

1. `GET .../sheets`: what is in the workbook (sheets, five or so rows of each, a suggested row of headings).
2. `POST .../import/preview`: every row read with the chosen sheet, heading row and columns: what would be added, what is a repeat, what is wrong and why.
3. `POST .../import/commit`: stores it. Done once per upload, file and choice of columns: a second press or a second window gets the first result back with `repeated: true`. Two presses at the same moment: one runs, the other is told `409 OLDDATA_IMPORT_RUNNING`.

Register rules (pure, nothing guessed):

- **Money** is read exactly, to the paise (`1,50,000.50`, `1500`, `(1,200.00)` for a negative where negatives are allowed), never through a float. A value with three decimals, a comma used as a decimal point (`12,50`), an exponent or text is a row error, never a guess. The largest single amount is `LIMITS.maxPaise` = 99,999,999,999 paise (rupees 99,99,99,999.99: just under one hundred crore rupees), so that the sum of a full import (50,000 rows) stays exact in a JSON number. Totals come back with `exact: true`.
- **Dates** are read day first (`05/04/2019` is 5 April 2019), as `YYYY-MM-DD`, or as an Excel serial number only when it lands between 1950 and 2100. A date that could be read two ways, or is not a real date, is a row error.
- **Repeats**: a row is skipped when the register already holds one with the same **kind, date, number, party and amount** (for a ledger: debit and credit). A line with **no number** (a bank statement, a cash book) is also told apart by its **description**, so two payments of the same amount on the same day to different people are two records. A repeat inside the same file is skipped too. Reading the same spreadsheet again adds nothing.
- A register import holds at most 50,000 rows.
- The reader (`xlsx.js`, no library, only zlib) works inside limits and says in words when a file is beyond them: 200 parts in the zip, 50 MB once unpacked (whatever the zip says about itself), 10 sheets, 60 columns, 50,000 rows when a sheet is read in full (a larger one is looked at: ten rows and the count), 1,000,000 cells, **32,767 characters in one cell or CSV field** (Excel's own limit: a longer text is refused, never cut short), a sheet name cut to 100. A web-page `DOCTYPE` or an entity anywhere in the workbook is refused. A formula is never run: its last saved value is read as text.
- **Undo** (`DELETE /old-data/:id/import/:batchId`) takes the whole batch out of the register; the same rows can be read in again.
- The register CSV export (`GET /old-data/records/export`) neutralises formulas (a cell that starts with `=`, `+`, `-`, `@`, tab or return gets a quote in front), has a BOM for Excel, is audited before it is sent, and is refused above 50,000 rows (`400 OLDDATA_EXPORT_TOO_BIG`: narrow it by kind or dates).

## The contract

All routes are under `/api/v1`, need a signed-in staff login, and answer in the usual `{ data, meta? }` / `{ error: { code, message, details? } }` envelope. **Requests carry money in rupees** (a number or digits with at most two decimals); **responses always carry integer paise**.

### Sending (every staff login, `olddata.upload`)

Send each file with `POST /files` (multipart): fields `file` (the file), `purpose` = `olddata.file`, and `name` (the original file name, UTF-8; the multipart header's own name is not trusted for non-English names). The answer is the stored file (`id`, `name`, `mime`, `size`; no `url`: an old-data file never has a link for its sender). Then name the ids:

`POST /old-data` body (strict, unknown fields are 422):

```json
{ "kind": "receipt", "fileIds": ["<id>", "<id>"], "partyName": "Hari Stores", "period": "FY 2018-19", "note": "Boxes 3 and 4" }
```

`kind` is required; `fileIds` 1 to 20 distinct ids of files you uploaded with the purpose `olddata.file` that are not yet in an upload; `partyName` at most 120, `period` at most 60, `note` at most 1000 characters (control characters removed, blank means not set). Returns **201** the owner view:

```json
{ "data": { "id": "...", "kind": "receipt", "kindLabel": "Payment receipt", "partyName": "Hari Stores", "period": "FY 2018-19", "note": null,
  "status": "received", "statusLabel": "Received", "returnReason": null, "canWithdraw": true,
  "createdAt": "...", "updatedAt": "...",
  "files": [ { "name": "receipt-march.pdf", "ext": "pdf", "mime": "application/pdf", "size": 48211 } ] } }
```

The sender never gets a file id, a link or the bytes back, and never learns what Finance made of it beyond `status`, `statusLabel` and (when returned) `returnReason`.

| Method and path | Who | What |
|---|---|---|
| `GET /old-data/meta` | `olddata.upload` | What the screen needs: `kinds[{key,label,reads: 'register'\|'live'\|null}]`, `statuses[{key,label}]`, `formats {extensions, groups[{label,extensions}], readable: ['xlsx','xlsm','csv'], text, refused}`, `limits {files, fileBytes, partyName, period, note, reason, reference}`, `upload {purpose: 'olddata.file', fileField: 'file', nameField: 'name'}`, `canHandle` (true with `olddata.manage`), `dedupe`, `liveBooks` (sentences to show) |
| `GET /old-data/mine?status&page&limit` | `olddata.upload` | The caller's own uploads, newest first, owner view; `meta` is the page meta |
| `POST /old-data` | `olddata.upload` | Above. 201 |
| `POST /old-data/:id/withdraw` | `olddata.upload`, own upload, status `received` only | The upload and its files are removed. `{ id, withdrawn: true }`. 404 for anyone else's or one already gone; `409 OLDDATA_STARTED` once Finance has started on it |

### Handling (Finance and the Super Admin, `olddata.manage`)

| Method and path | What |
|---|---|
| `GET /old-data?status&kind&uploaderId&from&to&q&page&limit` | The inbox, newest first. `data` is the handler view (below); `meta` is the page meta plus `meta.counts` `{received, in_review, filed, imported, returned}` for the whole company |
| `GET /old-data/:id` | One upload, handler view |
| `POST /old-data/:id/status` | `{ "status": "in_review" }` or `{ "status": "returned", "reason": "Page 2 is cut off, please send it again" }` (reason 3 to 500 characters, the sender is told in the app). Returns the upload. `409 OLDDATA_RETURNED`, `OLDDATA_DONE` (already filed or imported), `OLDDATA_IN_USE` (something of it is read into the system: undo that first) |
| `DELETE /old-data/:id` | Deletes the upload and its files. 204. `409 OLDDATA_IN_USE` while its spreadsheet still stands in the register (undo the import first) |
| `GET /old-data/:id/files/:fileId/open` | Audited **before** anything is given: `{ ...file, url, name, ext, expiresAt, expiresInSeconds }`. The `url` is a signed link that works for five minutes, answers `attachment` (never shown inside the app's page) with `Cache-Control: private, no-store`. If the audit row cannot be written the file is not opened: `503 AUDIT_UNAVAILABLE` |
| `POST /old-data/:id/files/:fileId/file` | File a paper with the details a person typed. Body (strict): `docDate` (`YYYY-MM-DD`), `partyName` (120), `customerId` or `vendorId` (not both; must be the company's), `amount` (rupees), `reference` (80), `note` (1000); **at least one of date, party (or a linked customer/vendor), amount, reference**. Filing again replaces the details. Returns the upload |
| `DELETE /old-data/:id/files/:fileId/file` | Take the filing details off (the file goes back to `pending` unless it was read in). Returns the upload. 404 if it was not filed |
| `GET /old-data/archive?q&kind&party&reference&from&to&amount&page&limit` | The filed papers, one row per file: `{uploadId, fileId, kind, kindLabel, name, ext, size, docDate, partyName, customerId, vendorId, linkedName, amount (paise), reference, note, filedBy, filedAt}`, newest paper first. `amount` in this query is in rupees and matches exactly |
| `GET /old-data/:id/files/:fileId/sheets` | `{ uploadId, fileId, name, kind, kindLabel, target: 'register'\|'customers'\|'vendors'\|null, canImport, fields (register kinds), sheets[{index, name, hidden, rowCount, columnCount, more, suggestedHeaderRow, rows[{row, cells}]}], defaultSheet }`. A cell longer than 200 characters is sent as its first 200 and `…` (`LIMITS.glanceChars`): a sheet is looked at, not downloaded |
| `POST /old-data/:id/files/:fileId/import/preview` | Body (strict, all optional): `sheet` (number from 0), `headerRow` (the sheet's own row number), `mapping` (`{ field: "Heading in the sheet" }`, `""` means none), `update` (customers and vendors: update what exists instead of skipping it), `negatives` (ledger: accept negative debit and credit). Returns `{ uploadId, fileId, kind, target, sheet {index,name}, headerRow, total, valid, creates, updates, invalid, duplicates, columns, headers, matched, fields, matchedBy, unmatched, rows[{row, data, errors, notes, duplicate, action}], totals {count, amount, debit, credit, exact} }` (`totals` for register kinds; the customer and vendor preview has the billing engine's own fields). `rows` holds every row with a problem first (at most 100) then the rest, 200 in all. A heading or a value longer than 200 characters is shown as its first 200 and `…`; the import itself reads and stores the whole text (a register party is cut to 120, and says so) |
| `POST /old-data/:id/files/:fileId/import/commit` | Same body. Returns `{ batchId, uploadId, fileId, kind, target, repeated, counts {total, created, updated, skipped, invalid}, errors[{row, message}], notes[{row, message}], totals, upload }` (at most 500 of each of errors and notes) |
| `DELETE /old-data/:id/import/:batchId` | Undo a register import: `{ batchId, undone: true, removed, upload }`. `409 OLDDATA_NOT_UNDOABLE` (customers / vendors), `OLDDATA_NOTHING_TO_UNDO`, `OLDDATA_IMPORT_RUNNING` |
| `GET /old-data/records?kind&q&party&number&from&to&uploadId&batchId&sort=date\|-date&page&limit` | The register: `{ id, kind, kindLabel, date, number, partyName, description, amount, debit, credit, status, uploadId, batchId, row, createdAt }` (amounts integer paise or null), with `meta.totals` and `meta.byKind` `{receipt, invoice, ledger}` each `{count, amount, debit, credit, exact}` for **everything the filter matches** (added up by the server, never by the page) |
| `GET /old-data/records/export?kind&q&party&number&from&to&uploadId&batchId` | CSV download (`text/csv`, `attachment`, `no-store`), amounts as plain rupees text. Audited first (`503 AUDIT_UNAVAILABLE`), refused above 50,000 rows (`400 OLDDATA_EXPORT_TOO_BIG`) |

The fixed paths (`/meta`, `/mine`, `/archive`, `/records`) are registered before `/:id`, so they are never read as an upload id.

Handler view of an upload:

```json
{ "id": "...", "kind": "invoice", "kindLabel": "Invoice", "partyName": null, "period": null, "note": null,
  "status": "in_review", "statusLabel": "In review", "returnReason": null,
  "uploader": { "id": "...", "name": "Asha" }, "handledBy": { "id": "...", "name": "Finance" }, "handledAt": "...",
  "createdAt": "...", "updatedAt": "...",
  "summary": { "files": 2, "pending": 1, "filed": 1, "imported": 0 },
  "files": [ { "id": "<fileId>", "name": "...", "ext": "xlsx", "mime": "...", "size": 1234, "state": "pending|filed|imported",
    "readable": true, "readError": null,
    "filed": { "docDate": "2019-04-05", "partyName": "...", "customerId": null, "vendorId": null, "amount": 15000050, "reference": "...", "note": null, "by": "...", "at": "..." },
    "imports": [ { "batchId": "...", "target": "register", "counts": { "total": 40, "created": 38, "updated": 0, "skipped": 1, "invalid": 1 }, "at": "...", "undone": false } ] } ] }
```

Where an upload stands (`status`): `received` (waiting) then `in_review` (Finance started), then `filed` (every file filed or read) or `imported` (at least one file read into the system), or `returned` (sent back with a reason; nothing more can be done with it). It moves by itself as files are filed or read; Finance never sets `filed` or `imported` by hand.

### Errors

| Status and code | When |
|---|---|
| 401 | No or invalid token; a customer token |
| 402 | The company's plan has no Billing (plan feature `billing`) |
| 403 | A staff login without the permission. `POST /files` with `olddata.file`: a login without `olddata.upload` |
| 404 | A vendor, distributor or dealer login (every `/old-data` route: `Route not found`); another company's, unknown, withdrawn or deleted upload or file; someone else's upload on `/mine` actions |
| 413 `FILE_TOO_LARGE` | A file over the limit (`limits.fileBytes`) |
| 415 `OLDDATA_FORMAT` | A type that is not accepted, or a file whose contents do not match its type (`details.accepted` lists the types) |
| 409 | `OLDDATA_STARTED`, `OLDDATA_RETURNED`, `OLDDATA_DONE`, `OLDDATA_IN_USE`, `OLDDATA_IMPORT_RUNNING`, `OLDDATA_NOT_UNDOABLE`, `OLDDATA_NOTHING_TO_UNDO`; also a file already in an upload, and "someone else changed this upload a moment ago" |
| 422 | `VALIDATION_ERROR` (strict bodies, money, dates), `OLDDATA_NOT_IMPORTABLE`, `OLDDATA_NOT_READABLE`, `OLDDATA_UNREADABLE`, `OLDDATA_NO_SHEET`, `OLDDATA_EMPTY_SHEET`, `OLDDATA_NO_ROWS` |
| 400 | `OLDDATA_EXPORT_TOO_BIG`; a heading row with nothing in it |
| 429 `RATE_LIMITED` | More than the per-person, per-minute cap for what the route does: create 30, read 120, open 30, file/status/undo/delete 60, preview and sheets 30, commit 10, export 6 (in memory, a restart resets the count) |
| 429 `UPLOAD_LIMIT` | The daily or waiting quota of `POST /files` with `olddata.file` |
| 503 `AUDIT_UNAVAILABLE` | A file open or a register export whose audit row could not be written; nothing was given out |

## Storing

Three models, all per company (`tenantId`). `OldUpload` and `LegacyRecord` are soft-deleted; `OldImport` is not (it is the record of what was read):

| Model | Holds |
|---|---|
| `OldUpload` | One sending: the kind, who sent it (id and name), the optional party, period and note, the status and return reason, and each file (stored file id, name, extension, type, size, SHA-256, whether the server can read it, its filing details, its imports) |
| `LegacyRecord` | One old invoice, receipt or ledger line of the register (kind, `YYYY-MM-DD` date, number, party, description, amount / debit / credit in integer paise, status, the upload, batch and sheet row it came from). A partial unique index on `dedupeKey` keeps a repeat from being stored twice |
| `OldImport` | One reading of one file with one choice of columns: the claim that makes a commit happen once, its status (`running`, `done`, `failed`, `undone`), counts, totals, the first 100 problems and notes |

The files themselves are in the file store with the purpose `olddata.file` (GridFS, like every other upload) and are marked `ref: { kind: 'OldUpload', id }` once they are in an upload.

### Files by their id (`GET|DELETE /files/:id`)

One rule (`services/file-guards.js`): before it is in an upload only the person who sent it knows the file, and with no link. Once it is in an upload the sender is told it does not exist (404), and Finance and the Super Admin are sent to the audited opener on the Old Data page (403 "Open this file from the Old Data page"). Nobody else, and no other company, is told it exists.

## Audit, notices, privacy

- Audit actions: `olddata.upload.create`, `.withdraw`, `.review`, `.return`, `.delete`; `olddata.file.open`; `olddata.archive.file`, `.unfile`; `olddata.import.preview`, `.commit`, `.undo`; `olddata.register.export`. A row names the upload, the kind, the number of files and counts. **Never a file name, file text, party or amount.**
- These rows are **hidden** from the dashboard activity feed and the staff report for everyone, and from the audit viewer (`GET /audit-logs`) for anyone without `olddata.manage`.
- Notices are in the app (`olddata.received` to everyone with `olddata.manage`, except the sender; `olddata.handled` to the sender when their upload is returned, filed or imported). Like every notice of the app they are also sent as a browser or phone push notice to that person's own devices when they have turned push on. They carry no file name or amount, only "N file(s) of old data were uploaded" or "Your upload was returned|filed|imported". No email, WhatsApp or SMS is sent.
- The company backup carries the three models, their files and their audit rows and notices **only for a person with `olddata.manage`**; for anyone else the backup leaves them out.
- "Delete old data" (Settings, `GET|POST /data/wipe`) has the category `olddata`: uploads, archive and register, with their files.
- Deleting a person's account keeps their uploads for Finance and replaces the name on them with "Deleted user".

## Tests

`backend/tests/olddata-parse.test.js` (money, dates, the workbook reader), `olddata.test.js` (sending, withdrawing, formats, the file rules, opening, filing, the archive), `olddata-access.test.js` (who may do what, partner logins, customers, other companies, rate limits), `olddata-import.test.js` (sheets, preview, commit, repeats, undo, customers and vendors, the register and its totals, the export), `olddata-data.test.js` (backup, account deletion, wipe), `olddata-review.test.js` (the second look, below); the table in `tests/file-guards.test.js` has the `olddata.file` row. The screens: `frontend/e2e/old-data.spec.ts`.

## Review: the second look (security, data integrity, privacy, truthfulness)

How: the code first, then every doubt proved by a test that fails without the fix (`backend/tests/olddata-review.test.js`: hostile workbooks built byte by byte, files put where they do not belong, people reaching for what is not theirs, the register against the live books, places where a name or an amount must never turn up, a fuzz of every route; plus one more screen test in `frontend/e2e/old-data.spec.ts`). Then 15 rules were broken on purpose, one at a time (an uploader may read the inbox, a sales login may import, a commit may run twice, the register writes a live payment, no limit on an unpacked file, no limit on a cell, a long text is sent whole, a macro workbook passes, and so on): each was caught by a failing test, and each file was put back byte for byte.

### Found and fixed

1. **A small file could stop the server for minutes.** The workbook reader is synchronous and several scans were quadratic: 100,000 empty row tags in a 5 KB file took 60 s; 2,000 cell styles sharing a 20 KB number format in a 1 KB file took 269 s; a number cell of 50,000 digits and a letter took 4 s; 40,000 unclosed CDATA markers took 1.4 s; 20,000 nested text tags crashed the request (500); a 10 MB sheet name was echoed back. Every scan is linear now (a number format is judged once) and the same files take milliseconds. New limits, said in words: one cell or CSV field holds at most 32,767 characters (Excel's own; a longer text is refused, never cut short), a sheet name is cut to 100.
2. **A file name could stop the server.** The name cleaner trimmed dots and spaces with a pattern that was quadratic: a 160 KB name of `. . . .` took 12 s (the name field takes up to 1 MB). It is a walk now, identical to the old rule on 300,000 random names.
3. **A crafted OpenDocument file answered 500** (a zip directory that points past the end of the file). It is 415 now.
4. **Macros were accepted** inside `.xlsx`, `.docx` and `.ods` (a VBA project, Excel 4.0 macro sheets, OpenDocument Basic or scripts), also behind a broken zip directory. Refused by what is inside; only `.xlsm` carries them, and nothing is ever run.
5. **UTF-16 web pages renamed `.txt` or `.csv` were accepted** (only one byte order was decoded). Both are refused.
6. **An e-mail could carry an old-data paper out.** The mail attachment check took any of the sender's files by id, and attaching moved the file out of its upload (so neither the upload nor "Delete old data" reached it any more) and sent it to any address. A file of a closed purpose cannot be attached ("This file cannot be attached here").
7. **Distinct lines were dropped as repeats.** Two ledger or bank lines of one day, party and amount with no voucher number (common) counted as one record. A line with no number is now told apart by its description too; numbered lines keep their identity, so earlier imports still match.
8. **A sender could take an upload back while Finance was reading its rows in.** The withdraw succeeded, the import then answered "Upload not found", and the rows stayed in the register with no upload to undo them from. Reading a sheet in, and filing a paper, now start the upload first (`received` to `in_review`, in one atomic step): a withdraw is then refused (409 `OLDDATA_STARTED`), and a withdrawn upload is never filed or read.
9. **A look at a sheet came back hundreds of times the size of the file.** A 5 KB workbook of long cells made the look at the sheet 1.9 MB and the check of customers 0.9 MB (about 50 MB for a file at the limits). The screens are sent the first 200 characters of a cell or heading and `…` (never half of an emoji); the import reads and stores the whole text.
10. **Words.** The too-long-cell message told people to "save a smaller .csv" (it is about one cell); it now says so. The docs said notices stay in the app; they are also pushed to the person's own browser or phone when push is on, and say so now.
11. **The screen spec failed on the first day of a month.** The Super Admin's month-end backup reminder opens a dialog over the page and the spec's clicks were caught by its backdrop. The spec says "Remind me later" up front now, as the other specs do (a test fix: the product was right).

### Checked and sound

The route and permission table against every role, partner login and customer token; mass assignment on every write route (who sent it, whose it is, where it stands, how it was read cannot be set); nobody but the Super Admin makes Finance (HR, a branch admin, a role that works like Finance, a personal grant); demotion and disabling take effect at once; the Super Admin cannot be locked out by saving roles. The `/files/:id` matrix, the opener (audited first, `attachment`, `nosniff`, `no-store`, a sandboxing CSP, a signed link that is refused after five minutes or when changed). The register touches no other collection (with a customer, a product, an invoice and a payment in the books, every collection but Old Data's own, the audit trail, notices, the file store, sessions and users is the same to the last field after an import and after its undo); a failed import leaves nothing; five presses and three uploads at once import once; undo takes out that batch only; amounts are exact paise and dates do not move a day in any time zone; totals come from the server for everything the filter matches; the CSV export is formula-safe in every text column; the billing engine's own rules (PAN against GSTIN, a phone the company already has) apply to customer and vendor sheets. Nothing typed into an upload or a filing (party, amount, reference, a file's text) is in the dashboard, staff report, audit viewer, notices, search, files list, customers, users, billing documents, payments, tasks, leads, a backup taken by someone without `olddata.manage`, or the server log (the notices, which are also sent over the socket and pushed, carry only generic words); audit rows carry ids and counts only; another company sees nothing. No route answers 5xx to nonsense in an id, a query or a body (a fuzz of every route as Finance and as a sales login). On screen: no claim of OCR, AI, a virus scan, or e-mail, SMS or WhatsApp; nothing private in a tab title, an address, local or session storage, or the cache.

### Left open

- **The reader is synchronous.** A workbook at the limits (50,000 rows of 20 columns) holds the server for about 1.2 s when read in full (0.3 s for the look); it used to be minutes for a crafted one, and a small crafted file is now quick. A worker thread or a queue would remove even this.
- **`olddata.manage` alone adds customers and vendors to the live lists** through the Billing import engine, without `customers.create` or `vendors.create` (built-in Finance does not hold those). It is by design (Finance and the Super Admin handle old data), with the engine's own rules.
- **No virus scanner** (said on the screens and above): the allow-list, the real-type check, the size limits, `attachment` and `nosniff` are the protection.
- Two lines that are identical in every way (date, number or description, party, amount) in one file are one record. Reversing a direction mark inside a cell's text is not removed (it is only ever shown).
- Returning, unfiling or deleting an upload is not ordered against a withdraw made in the same instant (the upload stays withdrawn; nothing is half stored).
- A file name such as `x.exe;.pdf`, and a PDF that is also a web page, are accepted: the name is only a label, and the file is only ever served as an attachment with `nosniff` and a sandboxing CSP.
- A party or heading cut at a fixed length can split an emoji in the stored register text (cosmetic).
