import type { Browser, BrowserContext, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { test, expect, signIn, PASSWORD } from './fixtures'
import { EXE, HTML, PNG, SVG, ZIP, pdf, sheetFile } from './olddata-files'

/**
 * Old Data: every staff login sends in the company's old papers and spreadsheets; only Finance and the Super Admin receive and handle them.
 *
 * One story in one stack, in order: an ordinary staff login (sales@) sends a PDF and a picture, a customers workbook, an invoices workbook and a
 * ledger CSV, with the refused files refused before anything is sent; a failed file keeps the others and only it is retried; one upload is
 * withdrawn and one is returned. Finance (finance@) opens a file through the audited opener, files a PDF with typed details, reads the
 * customers into the live list and the invoices and the ledger into the read-only register, exports it and undoes a batch. The Super
 * Admin has the same powers. The vendor, distributor and dealer logins see nothing and send no request; manager, HR and technician can
 * send but not handle.
 *
 * Names carry the run's stamp, so a second run does not clash. A screenshot of each screen (desktop light, phone dark) goes to $SHOTS.
 */
// Every test ends with screenshots of the screen in two sizes and two colour schemes: that takes a while.
test.describe.configure({ mode: 'serial', timeout: 120_000 })

const S = String(Date.now() % 1_000_000).padStart(6, '0')
const API = /\/api\/v1\//
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' })

type Who = { email: string; ctx: BrowserContext; page: Page; reqs: string[]; problems: string[]; api: BrowserContext }
const people: Record<string, Who> = {}
/** What a test asked the server to refuse on purpose (a forced 500) is not a problem of the page: it is taken off the list here. */
function forgive(re: RegExp) {
  for (const w of Object.values(people)) w.problems = w.problems.filter((p) => !re.test(p))
}

async function person(browser: Browser, email: string): Promise<Who> {
  if (people[email]) return people[email]
  const ctx = await browser.newContext()
  // The month-end backup reminder opens a dialog over a Super Admin's page 2.5 s after it loads, in the first days of a month: "Remind me later".
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  const page = await ctx.newPage()
  const w: Who = { email, ctx, page, reqs: [], problems: [], api: await browser.newContext() }
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) w.problems.push(`console: ${m.text()}`)
  })
  page.on('pageerror', (e) => w.problems.push(`pageerror: ${e.message}`))
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (u.pathname.startsWith('/api/v1/old-data')) w.reqs.push(`${r.method()} ${u.pathname}${u.search}`)
  })
  page.on('response', (r) => {
    if (!API.test(r.url()) || r.status() < 400) return
    const line = `http ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`
    w.problems.push(line)
  })
  await signIn(page, email)
  people[email] = w
  return w
}

// ----- The API, for what a test prepares and checks behind the page (its own browser context: its own sign-in) -----
const tokens: Record<string, string> = {}
async function bearer(w: Who, fresh = false) {
  if (!fresh && tokens[w.email]) return tokens[w.email]
  const res = await w.api.request.post('/api/v1/auth/login', { data: { email: w.email, password: PASSWORD } })
  expect(res.ok(), `API sign-in of ${w.email}`).toBeTruthy()
  tokens[w.email] = (await res.json()).data.accessToken
  return tokens[w.email]
}
type Res = { status: number; data: any; meta: any; error: any } // eslint-disable-line @typescript-eslint/no-explicit-any
async function call(w: Who, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<Res> {
  const send = async (fresh: boolean) => w.api.request.fetch(`/api/v1${path}`, { method, headers: { authorization: `Bearer ${await bearer(w, fresh)}` }, ...(body !== undefined ? { data: body } : {}) })
  let r = await send(false)
  if (r.status() === 401) r = await send(true)
  const json = await r.json().catch(() => ({}))
  return { status: r.status(), data: json.data, meta: json.meta, error: json.error }
}

test.afterEach(() => {
  const all = Object.values(people).flatMap((w) => w.problems.splice(0))
  expect(all, all.join('\n')).toEqual([])
})
test.afterAll(async () => {
  for (const w of Object.values(people)) {
    await w.ctx.close().catch(() => undefined)
    await w.api.close().catch(() => undefined)
  }
})

// ----- Screens: screenshots, sideways scroll, tap targets -----
/** Interactive controls of the page content that are shorter than a finger on a phone (the app's own menus are not ours). */
async function smallTargets(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(300)
  const small = await page.evaluate(() => {
    const out: string[] = []
    const roots = [...document.querySelectorAll<HTMLElement>('main, [role=dialog]')]
    const seen = new Set<Element>()
    for (const root of roots) {
      root.querySelectorAll<HTMLElement>('button, a[href], select, input:not([type=hidden]):not([type=file]), textarea, [role=tab], [role=radio], [role=checkbox]').forEach((el) => {
        // A switch is 24 px drawn, and the shared component widens what can be pressed to 44 px on a phone.
        if (seen.has(el) || el.getAttribute('role') === 'switch') return
        seen.add(el)
        const r = el.getBoundingClientRect()
        const visible = r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden]')
        if (visible && r.height < 35.9) out.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}" is ${Math.round(r.height * 10) / 10} px high`)
      })
    }
    return out
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  return small
}

/** The screen as it is: desktop light, then phone dark (the page must not scroll sideways, and every control must be a finger high). */
async function shot(page: Page, name: string) {
  const dir = process.env.SHOTS
  const sideways = async (label: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth), `${label}: the page scrolls sideways at 390 px`).toBeLessThanOrEqual(390)
  // A window on top (a dialog or a side panel) is shot as it is; a page is shot whole, from top to bottom.
  const whole = (await page.getByRole('dialog').count()) === 0
  if (dir) {
    await page.emulateMedia({ colorScheme: 'light' })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${dir}/${name}-desktop-light.png`, fullPage: whole })
    await page.emulateMedia({ colorScheme: 'dark' })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(400)
  if (dir) await page.screenshot({ path: `${dir}/${name}-phone-dark.png`, fullPage: whole })
  await sideways(name)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ colorScheme: 'light' })
  const small = await smallTargets(page)
  expect(small, `${name}: controls shorter than a finger`).toEqual([])
}

// ----- What the story passes along -----
const made: Record<string, string> = {}
const CUSTOMERS = [1, 2, 3, 4, 5].map((i) => ({ name: `OldCust ${S} ${i}`, phone: `9${S}${100 + i}`, city: 'Pune' }))
const INVOICES = [
  ['Invoice No', 'Date', 'Customer', 'Amount', 'Status'],
  [`INV-${S}-1`, '05/04/2019', 'Hari Stores', '15,000.50', 'Paid'],
  [`INV-${S}-2`, '2019-04-06', 'Ram Traders', 2500, 'Unpaid'],
  [`INV-${S}-3`, '07-04-2019', 'Hari Stores', 100, 'Paid'],
  [`INV-${S}-4`, { date: 43561 }, 'Big Mart', '1,00,000.00', 'Paid'],
  [`INV-${S}-5`, '08/04/2019', 'Bad Amount Ltd', '12,50', 'Paid'],
  [`INV-${S}-2`, '2019-04-06', 'Ram Traders', 2500, 'Unpaid'],
] as const
const LEDGER = [
  'Date,Voucher No,Particulars,Debit,Credit',
  `01/04/2019,V-${S}-1,Opening balance,,"1,00,000.00"`,
  `02/04/2019,V-${S}-2,Rent paid,"25,000.50",`,
  `03/04/2019,V-${S}-3,Reversal of rent,(500.00),`,
].join('\n')

/** What a number of paise reads as, written out by the test itself (the page must show the same). */
const rupees = (paise: number) => {
  const n = Math.abs(paise)
  return `${paise < 0 ? '−' : ''}₹${Math.floor(n / 100).toLocaleString('en-IN')}.${String(n % 100).padStart(2, '0')}`
}

async function uploadPage(page: Page) {
  await page.goto('/old-data')
  // The page starts by asking who is signed in: on a busy machine that takes a while.
  await expect(page.getByRole('heading', { name: 'Old Data', level: 1 })).toBeVisible({ timeout: 20_000 })
}
const chooser = (page: Page) => page.locator('input[aria-label="Choose files"]')
const sendButton = (page: Page, n: number) => page.getByRole('button', { name: `Send ${n} ${n === 1 ? 'file' : 'files'}` })

/** Sends one upload from the Upload tab and returns the answer the server gave. */
async function send(page: Page, kind: string, files: { name: string; mimeType: string; buffer: Buffer }[], about: { party?: string; period?: string; note?: string } = {}) {
  const more = page.getByRole('button', { name: 'Send more' })
  if (await more.isVisible().catch(() => false)) await more.click()
  await page.getByRole('radio', { name: kind, exact: true }).click()
  await chooser(page).setInputFiles(files)
  for (const f of files) await expect(page.getByRole('list', { name: 'Chosen files' }).getByRole('listitem').filter({ hasText: f.name })).toContainText('ready to send')
  if (about.party) await page.getByLabel('Party', { exact: true }).fill(about.party)
  if (about.period) await page.getByLabel('Period or date', { exact: true }).fill(about.period)
  if (about.note) await page.getByLabel('Note', { exact: true }).fill(about.note)
  const made = page.waitForResponse((r) => r.url().endsWith('/api/v1/old-data') && r.request().method() === 'POST')
  await sendButton(page, files.length).click()
  const res = await made
  expect(res.status()).toBe(201)
  await expect(page.getByRole('heading', { name: new RegExp(`^Sent: ${files.length} ${files.length === 1 ? 'file' : 'files'} received as`) })).toBeVisible()
  return (await res.json()).data as { id: string; status: string; files: Record<string, unknown>[] }
}
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const PDFT = 'application/pdf'

// =====================================================================================================================================

test('an ordinary staff login finds Old Data in the menu, with only the Upload and My uploads tabs', async ({ browser }) => {
  const sales = await person(browser, 'sales@demo.local')
  await expect(menu(sales.page).getByRole('link', { name: /^Old Data/ })).toBeVisible()
  await menu(sales.page).getByRole('link', { name: /^Old Data/ }).click()
  await expect(sales.page).toHaveURL(/\/old-data/)
  // The first visit loads the page's code: on a busy machine that takes a while.
  await expect(sales.page.getByRole('heading', { name: 'Old Data', level: 1 })).toBeVisible({ timeout: 20_000 })
  const tabs = sales.page.getByRole('tablist', { name: 'Old Data' })
  await expect(tabs.getByRole('tab', { name: 'Upload', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(tabs.getByRole('tab', { name: /^My uploads/ })).toBeVisible()
  for (const name of [/^Inbox/, /^Archive/, /^Old records/]) await expect(tabs.getByRole('tab', { name })).toHaveCount(0)
  await expect(sales.page.getByText('What are you sending?').first()).toBeVisible()
  await shot(sales.page, 'upload-empty')
})

test('files that would be refused are refused before anything is sent, in the server\'s words', async ({ browser }) => {
  const { page, reqs } = await person(browser, 'sales@demo.local')
  const meta = page.waitForResponse((r) => r.url().endsWith('/api/v1/old-data/meta'))
  await uploadPage(page)
  const limit = ((await (await meta).json()).data.limits.fileBytes) as number
  const posted: string[] = []
  page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/v1\/files$/.test(r.url())) posted.push(r.url()) })

  await chooser(page).setInputFiles([
    { name: 'statement.pdf', mimeType: PDFT, buffer: EXE },
    { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: HTML },
    { name: 'tool.exe', mimeType: 'application/octet-stream', buffer: EXE },
    { name: 'backup.zip', mimeType: 'application/zip', buffer: ZIP },
    { name: 'logo.svg', mimeType: 'image/svg+xml', buffer: SVG },
    { name: 'invoice.exe.pdf', mimeType: PDFT, buffer: pdf('x') },
    { name: 'big.pdf', mimeType: PDFT, buffer: Buffer.alloc(limit + 1, 0x20) },
    { name: 'empty.pdf', mimeType: PDFT, buffer: Buffer.alloc(0) },
    { name: `good-${S}.pdf`, mimeType: PDFT, buffer: pdf('good') },
  ])
  const list = page.getByRole('list', { name: 'Chosen files' })
  const row = (name: string) => list.getByRole('listitem').filter({ hasText: name })
  await expect(row('statement.pdf')).toContainText(/says it is a \.pdf file, but its content is a program/)
  await expect(row('photo.jpg')).toContainText(/says it is a \.jpg file, but its content is a web page or markup/)
  await expect(row('tool.exe')).toContainText(/is not a kind of file Old Data accepts \(\.exe\)\. It is on the list of kinds that are never accepted/)
  await expect(row('backup.zip')).toContainText(/is not a kind of file Old Data accepts \(\.zip\)/)
  // The list of what is accepted is written once, above the files, not on each of them.
  await expect(page.getByText(/Accepted: PDF, Excel/)).toHaveCount(1)
  await expect(row('logo.svg')).toContainText(/is not a kind of file Old Data accepts \(\.svg\)/)
  await expect(row('invoice.exe.pdf')).toContainText(/has a program, script, web page or archive extension in its name/)
  await expect(row('big.pdf')).toContainText(new RegExp(`is larger than ${Number((limit / 1024 / 1024).toFixed(1))} MB`))
  await expect(row('empty.pdf')).toContainText(/is empty/)
  await expect(row(`good-${S}.pdf`)).toContainText('Looks fine, ready to send')
  // Sending is held back until the refused files are taken off the list, and nothing went to the server.
  await expect(sendButton(page, 1)).toBeDisabled()
  await expect(page.getByText(/Remove the 8 files marked “Not accepted” before sending/)).toBeVisible()
  expect(posted).toEqual([])
  await shot(page, 'upload-refused')

  // Each × takes one off; the focus goes to the button that adds more, not to the page.
  while ((await page.getByRole('button', { name: /^Remove (?!good-)/ }).count()) > 0) await page.getByRole('button', { name: /^Remove (?!good-)/ }).first().click()
  await expect(list.getByRole('listitem')).toHaveCount(1)
  await expect(sendButton(page, 1)).toBeEnabled()
  // Send with no kind chosen: the words beside the chips, and the focus goes there.
  await sendButton(page, 1).click()
  await expect(page.getByText(/Choose what you are sending, so that Finance knows how to read it/)).toBeVisible()
  await expect(page.getByRole('radio', { name: 'Payment receipt' })).toBeFocused()
  expect(posted).toEqual([])
  await page.getByRole('button', { name: `Remove good-${S}.pdf` }).click()
  expect(reqs.filter((r) => /POST/.test(r))).toEqual([])
})

test('sales sends a PDF and a picture as payment receipts: one press sends once, and the sender gets no file id or link back', async ({ browser }) => {
  const { page } = await person(browser, 'sales@demo.local')
  await uploadPage(page)
  let filePosts = 0
  let uploadPosts = 0
  page.on('request', (r) => {
    if (r.method() !== 'POST') return
    if (/\/api\/v1\/files$/.test(r.url())) filePosts += 1
    if (/\/api\/v1\/old-data$/.test(r.url())) uploadPosts += 1
  })
  await page.getByRole('radio', { name: 'Payment receipt' }).click()
  await chooser(page).setInputFiles([
    { name: `receipt-${S}.pdf`, mimeType: PDFT, buffer: pdf(`receipt ${S}`) },
    { name: `scan-${S}.png`, mimeType: 'image/png', buffer: PNG },
  ])
  await page.getByLabel('Party', { exact: true }).fill('Hari Stores')
  await page.getByLabel('Period or date', { exact: true }).fill('FY 2018-19')
  await page.getByLabel('Note', { exact: true }).fill('Boxes 3 and 4')
  await expect(page.getByRole('list', { name: 'Chosen files' }).getByRole('listitem').filter({ hasText: `scan-${S}.png` })).toContainText('Picture')
  await shot(page, 'upload-ready')
  const made201 = page.waitForResponse((r) => r.url().endsWith('/api/v1/old-data') && r.request().method() === 'POST')
  await sendButton(page, 2).dblclick()
  const res = await made201
  await expect(page.getByRole('heading', { name: /^Sent: 2 files received as “Payment receipt”/ })).toBeVisible()
  expect(filePosts).toBe(2)
  expect(uploadPosts).toBe(1)
  const up = (await res.json()).data as { id: string; status: string; canWithdraw: boolean; files: Record<string, unknown>[] }
  made.receiptUpload = up.id
  expect(up.status).toBe('received')
  // What the sender gets back: names, types and sizes, never an id, a link or bytes.
  expect(Object.keys(up.files[0]).sort()).toEqual(['ext', 'mime', 'name', 'size'])
  expect(JSON.stringify(up)).not.toMatch(/url|signature/i)
  await shot(page, 'upload-sent')
})

test('sales sends a customers workbook, an invoices workbook and a ledger CSV', async ({ browser }) => {
  const { page } = await person(browser, 'sales@demo.local')
  await uploadPage(page)
  const customers = sheetFile([['Name', 'Phone', 'City'], ...CUSTOMERS.map((c) => [c.name, c.phone, c.city]), ['', '9999999999', 'Nowhere']])
  made.customersUpload = (await send(page, 'Customer details', [{ name: `customers-${S}.xlsx`, mimeType: XLSX, buffer: customers }], { party: 'Old customer list' })).id
  made.invoicesUpload = (await send(page, 'Invoice', [{ name: `invoices-${S}.xlsx`, mimeType: XLSX, buffer: sheetFile(INVOICES.map((r) => [...r])) }], { period: 'April 2019' })).id
  made.ledgerUpload = (await send(page, 'Ledger', [{ name: `ledger-${S}.csv`, mimeType: 'text/csv', buffer: Buffer.from(LEDGER) }], { party: 'Main cash book' })).id
  expect(Object.values(made).every(Boolean)).toBe(true)
})

test('a file that fails to send is told, the others stay sent, and only the failed one is sent again', async ({ browser }) => {
  const { page } = await person(browser, 'sales@demo.local')
  await uploadPage(page)
  const counts = { files: 0, uploads: 0 }
  page.on('request', (r) => {
    if (r.method() !== 'POST') return
    if (/\/api\/v1\/files$/.test(r.url())) counts.files += 1
    if (/\/api\/v1\/old-data$/.test(r.url())) counts.uploads += 1
  })
  let failed = false
  await page.route('**/api/v1/files', async (route) => {
    if (route.request().method() === 'POST' && !failed && (route.request().postDataBuffer() || Buffer.alloc(0)).includes(`second-${S}.pdf`)) {
      failed = true
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'BROKEN', message: 'The file store is not answering. Try again in a moment.' } }) })
      return
    }
    await route.continue()
  })
  await page.getByRole('radio', { name: 'Other', exact: true }).click()
  await chooser(page).setInputFiles([
    { name: `first-${S}.pdf`, mimeType: PDFT, buffer: pdf(`first ${S}`) },
    { name: `second-${S}.pdf`, mimeType: PDFT, buffer: pdf(`second ${S}`) },
  ])
  const list = page.getByRole('list', { name: 'Chosen files' })
  await expect(list.getByRole('listitem').filter({ hasText: `second-${S}.pdf` })).toContainText('ready to send')
  await sendButton(page, 2).click()
  const second = list.getByRole('listitem').filter({ hasText: `second-${S}.pdf` })
  await expect(second).toContainText('Not sent: The file store is not answering. Try again in a moment.')
  await expect(list.getByRole('listitem').filter({ hasText: `first-${S}.pdf` })).toContainText('Uploaded, waiting to be sent in')
  await expect(page.getByRole('alert').filter({ hasText: 'could not be sent' })).toBeVisible()
  // The files are still on the page, and no upload was made.
  expect(counts).toEqual({ files: 2, uploads: 0 })
  await shot(page, 'upload-failed')
  // Again: one file goes (the failed one), then the upload is made with both.
  const made201 = page.waitForResponse((r) => r.url().endsWith('/api/v1/old-data') && r.request().method() === 'POST')
  await sendButton(page, 2).click()
  expect((await made201).status()).toBe(201)
  await expect(page.getByRole('heading', { name: /^Sent: 2 files received as “Other”/ })).toBeVisible()
  expect(counts).toEqual({ files: 3, uploads: 1 })
  await page.unroute('**/api/v1/files')
  // The 500 is the answer this test asked for, so it is not a problem of the page.
  forgive(/http 500 POST \/api\/v1\/files/)
})

test('My uploads shows each as received; long names stay inside; an upload is taken back while it is received', async ({ browser }) => {
  const { page } = await person(browser, 'sales@demo.local')
  await uploadPage(page)
  const longName = `${'N'.repeat(96)}.pdf`
  await send(page, 'Vendor details', [{ name: longName, mimeType: PDFT, buffer: pdf('long') }], { party: 'P'.repeat(110), note: 'W'.repeat(400) })
  await send(page, 'Other', [{ name: `withdraw-${S}.pdf`, mimeType: PDFT, buffer: pdf('withdraw') }], { party: `Withdraw ${S}` })
  await page.getByRole('button', { name: 'See my uploads' }).click()
  await expect(page.getByRole('heading', { name: 'My uploads', level: 2 })).toBeVisible()
  const list = page.getByRole('list', { name: 'My uploads' })
  const cards = list.locator(':scope > li')
  await expect(cards.filter({ hasText: 'Hari Stores' })).toContainText('Received')
  await expect(cards.filter({ hasText: 'Hari Stores' })).toContainText(`receipt-${S}.pdf`)
  await expect(cards.filter({ hasText: 'Hari Stores' })).toContainText('FY 2018-19')
  for (const key of ['customers', 'invoices', 'ledger']) await expect(cards.filter({ hasText: `${key}-${S}` })).toContainText('Received')
  // A name or a party of one long word wraps inside its card.
  const long = cards.filter({ hasText: longName })
  await expect(long).toHaveCount(1)
  expect(await long.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  // No button opens a file again: the sender only ever sees names.
  await expect(list.getByRole('button', { name: /^Open/ })).toHaveCount(0)
  await expect(list.getByRole('link')).toHaveCount(0)
  await shot(page, 'mine')

  // Taken back: the confirmation, then it is gone and the focus is on the list's heading.
  const mine = cards.filter({ hasText: `Withdraw ${S}` })
  await mine.getByRole('button', { name: /^Take it back/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Take this upload back?' })
  await expect(dialog).toBeVisible()
  await shot(page, 'mine-withdraw')
  const done = page.waitForResponse((r) => /\/old-data\/[0-9a-f]{24}\/withdraw$/.test(r.url()))
  await dialog.getByRole('button', { name: 'Take it back' }).click()
  expect((await done).status()).toBe(200)
  await expect(cards.filter({ hasText: `Withdraw ${S}` })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'My uploads', level: 2 })).toBeFocused()
  // The status chips: the uploads that are received, and none returned yet.
  await page.getByRole('radio', { name: 'Returned' }).click()
  await expect(page.getByText('No uploads in this state')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('radio', { name: 'All', exact: true }).click()
})

test('a login that cannot handle old data has no inbox tab, asks for none, and is refused by the API', async ({ browser }) => {
  const w = await person(browser, 'sales@demo.local')
  const { page } = w
  await uploadPage(page)
  await page.getByRole('tab', { name: /^My uploads/ }).click()
  await expect(page.getByRole('heading', { name: 'My uploads', level: 2 })).toBeVisible()
  // Everything this login asked of /old-data belongs to sending and to its own list: never the inbox, archive or register.
  expect(w.reqs.filter((r) => /^GET \/api\/v1\/old-data(\?.*)?$/.test(r) || /archive|records|\/open|\/status|\/import|\/file(\?|$)/.test(r))).toEqual([])
  expect(w.reqs.some((r) => /^GET \/api\/v1\/old-data\/meta/.test(r))).toBe(true)
  expect(w.reqs.some((r) => /^GET \/api\/v1\/old-data\/mine/.test(r))).toBe(true)
  // The API says no as well.
  for (const path of ['/old-data', '/old-data/archive', '/old-data/records', '/old-data/records/export', `/old-data/${made.receiptUpload}`, `/old-data/${made.receiptUpload}/files/${made.receiptUpload}/open`]) {
    const r = await call(w, 'GET', path)
    expect(r.status, path).toBe(403)
  }
  const forged = await call(w, 'POST', `/old-data/${made.receiptUpload}/status`, { status: 'returned', reason: 'I am not allowed to do this' })
  expect(forged.status).toBe(403)
  const mine = await call(w, 'GET', '/old-data/mine')
  expect(mine.status).toBe(200)
  expect(mine.data.length).toBeGreaterThan(0)
  expect(mine.data.every((u: { uploader?: unknown }) => u.uploader === undefined)).toBe(true)
  // A file that is in an upload cannot be fetched again by its id.
  const sent = (await call(w, 'GET', '/old-data/mine')).data[0]
  expect(JSON.stringify(sent)).not.toMatch(/fileId|url|signature/i)
})

// ----------------------------------------------- Finance -----------------------------------------------------------------------

test('Finance sees the inbox: every upload, with the counts, and not the one that was taken back', async ({ browser }) => {
  const fin = await person(browser, 'finance@demo.local')
  const { page } = fin
  await uploadPage(page)
  const first = await call(fin, 'GET', '/old-data?limit=20')
  // The handler tabs are drawn, with the waiting count the server worked out.
  const tabs = page.getByRole('tablist', { name: 'Old Data' })
  for (const name of [/^Inbox/, /^Archive$/, /^Old records$/, /^Upload$/, /^My uploads/]) await expect(tabs.getByRole('tab', { name })).toBeVisible()
  const count = (await call(fin, 'GET', '/old-data?status=received&limit=1')).meta.total
  await expect(tabs.getByRole('tab', { name: `Inbox (${count} waiting)` })).toBeVisible()
  const rows = page.getByRole('list', { name: 'Uploads' }).getByRole('button')
  await expect(rows.filter({ hasText: 'Hari Stores' })).toHaveCount(1)
  await expect(rows.filter({ hasText: 'Old customer list' })).toHaveCount(1)
  await expect(rows.filter({ hasText: 'Main cash book' })).toHaveCount(1)
  await expect(rows.filter({ hasText: `Withdraw ${S}` })).toHaveCount(0)
  expect((await call(fin, 'GET', `/old-data?q=Withdraw%20${S}`)).meta.total).toBe(0)
  // The chips carry the server's counts, one per status.
  for (const [status, label] of [['received', 'Received'], ['in_review', 'In review'], ['filed', 'Filed'], ['imported', 'Imported'], ['returned', 'Returned']] as const) {
    await expect(page.getByRole('radio', { name: `${label} (${first.meta.counts[status]})` })).toBeVisible()
  }
  await shot(page, 'inbox')
  // A filter narrows the list.
  await page.getByLabel('Search the uploads').fill(`Main cash`)
  await expect(rows).toHaveCount(1)
  await page.getByLabel('Search the uploads').fill('')
  await page.getByLabel('Kind', { exact: true }).selectOption('invoice')
  await expect(rows.filter({ hasText: 'April 2019' })).toHaveCount(1)
  await page.getByRole('button', { name: 'Clear the filters' }).click()
})

test('Finance starts on an upload, opens a file through the audited opener, and files it with typed details', async ({ browser }) => {
  const fin = await person(browser, 'finance@demo.local')
  const { page } = fin
  await uploadPage(page)
  await page.getByRole('list', { name: 'Uploads' }).getByRole('button').filter({ hasText: 'Hari Stores' }).click()
  const panel = page.getByRole('dialog', { name: /^Payment receipt · 2 files/ })
  await expect(panel).toBeVisible()
  await expect(panel.getByText('Received', { exact: true }).first()).toBeVisible()
  await expect(panel.getByText('Boxes 3 and 4')).toBeVisible()
  await shot(page, 'panel')

  await panel.getByRole('button', { name: 'Mark as in review' }).click()
  await expect(panel.getByText('In review', { exact: true }).first()).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Where it stands' })).toBeFocused()

  // The opener: a request only when the button is pressed, audited before anything is given, no-store, and a link that works.
  const before = fin.reqs.filter((r) => /\/open$/.test(r)).length
  expect(before).toBe(0)
  const asked = page.waitForResponse((r) => /\/old-data\/[0-9a-f]{24}\/files\/[0-9a-f]{24}\/open$/.test(r.url()))
  const [tab] = await Promise.all([page.waitForEvent('popup'), panel.getByRole('button', { name: `Open receipt-${S}.pdf` }).click()])
  const r = await asked
  expect(r.status()).toBe(200)
  expect(r.headers()['cache-control'] || '').toMatch(/no-store/)
  const opened = (await r.json()).data as { url: string; expiresInSeconds: number }
  expect(opened.expiresInSeconds).toBeGreaterThan(0)
  expect(opened.expiresInSeconds).toBeLessThanOrEqual(300)
  const bytes = await page.request.get(new URL(opened.url, page.url()).href)
  expect(bytes.status()).toBe(200)
  expect(bytes.headers()['content-disposition'] || '').toMatch(/attachment/)
  expect(bytes.headers()['x-content-type-options']).toBe('nosniff')
  expect((await bytes.body()).subarray(0, 5).toString()).toBe('%PDF-')
  await tab.close().catch(() => undefined)
  expect(fin.reqs.filter((x) => /\/open$/.test(x))).toHaveLength(1)
  // No link is kept on the page.
  expect(await page.evaluate(() => [...document.querySelectorAll('a[href]')].filter((a) => /\/files\/|signature|expires/i.test(a.getAttribute('href') || '')).length)).toBe(0)

  // File it: a comma for a decimal point is refused, and nothing is sent.
  await panel.getByRole('button', { name: `File receipt-${S}.pdf` }).click()
  const dialog = page.getByRole('dialog', { name: 'File this paper' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel('Party', { exact: true })).toHaveValue('Hari Stores')
  const filing: string[] = []
  page.on('request', (q) => { if (q.method() === 'POST' && /\/file$/.test(q.url())) filing.push(q.postData() || '') })
  await dialog.getByLabel('Date on the paper').fill('2019-04-05')
  await dialog.getByLabel('Amount (₹)').fill('12,50')
  await dialog.getByLabel('Reference').fill(`RC-${S}-1`)
  await dialog.getByRole('button', { name: 'File it' }).click()
  await expect(dialog.getByText(/uses a comma as the decimal point/)).toBeVisible()
  expect(filing).toEqual([])
  await shot(page, 'file-dialog')
  await dialog.getByLabel('Amount (₹)').fill('1,50,000.50')
  const saved = page.waitForResponse((x) => /\/old-data\/[0-9a-f]{24}\/files\/[0-9a-f]{24}\/file$/.test(x.url()) && x.request().method() === 'POST')
  await dialog.getByRole('button', { name: 'File it' }).click()
  expect((await saved).status()).toBe(200)
  // The amount went as exact digits, never as a floating-point number.
  expect(JSON.parse(filing[0]).amount).toBe('150000.50')
  await expect(dialog).toBeHidden()
  const fileRow = panel.getByRole('listitem').filter({ hasText: `receipt-${S}.pdf` })
  await expect(fileRow.getByText('Filed', { exact: true }).first()).toBeVisible()
  await expect(fileRow.getByLabel('Filing details', { exact: true })).toContainText('₹1,50,000.50')
  await expect(fileRow.getByLabel('Filing details', { exact: true })).toContainText(/5 Apr,? 2019/)
  await expect(fileRow.getByLabel('Filing details', { exact: true })).toContainText(`RC-${S}-1`)
  // Take the details off and file again (the details replace the earlier ones).
  await fileRow.getByRole('button', { name: `Take the filing details off receipt-${S}.pdf` }).click()
  await page.getByRole('dialog', { name: 'Take the filing details off?' }).getByRole('button', { name: 'Take them off' }).click()
  await expect(fileRow.getByText('Waiting', { exact: true })).toBeVisible()
  await fileRow.getByRole('button', { name: `File receipt-${S}.pdf` }).click()
  await dialog.getByLabel('Date on the paper').fill('2019-04-05')
  await dialog.getByLabel('Amount (₹)').fill('150000.50')
  await dialog.getByLabel('Reference').fill(`RC-${S}-1`)
  await dialog.getByRole('button', { name: 'File it' }).click()
  await expect(fileRow.getByText('Filed', { exact: true }).first()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
})

test('the archive finds the filed paper by reference, date, party and exact amount, and opens it through the opener', async ({ browser }) => {
  const fin = await person(browser, 'finance@demo.local')
  const { page } = fin
  const seen: string[] = []
  page.on('response', async (r) => {
    if (/\/old-data\/archive/.test(r.url())) seen.push(`${r.status()} ${r.url().replace(/^.*\/api\/v1/, '')} ${(await r.text().catch(() => '')).slice(0, 400)}`)
  })
  await uploadPage(page)
  await page.getByRole('tab', { name: 'Archive' }).click()
  await expect(page.getByRole('heading', { name: 'Archive of filed papers' })).toBeVisible()
  await page.getByLabel('Reference', { exact: true }).filter({ visible: true }).fill(`RC-${S}-1`)
  const table = page.getByRole('table', { name: 'Filed papers' })
  const row = table.locator('tbody tr')
  try {
    await expect(row).toHaveCount(1)
  } catch (e) {
    throw new Error(`${(e as Error).message}\nArchive answers: ${seen.join(' | ')}\nAPI: ${JSON.stringify((await call(fin, 'GET', '/old-data/archive')).data).slice(0, 600)}`)
  }
  const api = (await call(fin, 'GET', `/old-data/archive?reference=RC-${S}-1`)).data[0] as { amount: number; docDate: string; name: string }
  expect(api.amount).toBe(15000050)
  await expect(row).toContainText(rupees(api.amount))
  await expect(row).toContainText(/5 Apr,? 2019/)
  await expect(row).toContainText(api.name)
  await shot(page, 'archive')
  // By exact amount: found; one paisa off: not found; a comma decimal is refused beside the field.
  await page.getByLabel('Reference', { exact: true }).filter({ visible: true }).fill('')
  await page.getByLabel('Exact amount (₹)').fill('150000.50')
  await expect(row).toHaveCount(1)
  await page.getByLabel('Exact amount (₹)').fill('150000.51')
  await expect(page.getByText('No filed paper matches')).toBeVisible()
  await page.getByLabel('Exact amount (₹)').fill('1500,00')
  await expect(page.getByText(/uses a comma as the decimal point/).first()).toBeVisible()
  await page.getByLabel('Exact amount (₹)').fill('')
  await page.getByLabel('Party', { exact: true }).filter({ visible: true }).fill('hari')
  await expect(row.first()).toContainText('Hari Stores')
  // It opens through the audited opener (one request, when pressed).
  const opens = fin.reqs.filter((r) => /\/open$/.test(r)).length
  const asked = page.waitForResponse((r) => /\/open$/.test(r.url()))
  const [tab] = await Promise.all([page.waitForEvent('popup'), row.first().getByRole('button', { name: /^Open / }).click()])
  expect((await asked).status()).toBe(200)
  await tab.close().catch(() => undefined)
  expect(fin.reqs.filter((r) => /\/open$/.test(r))).toHaveLength(opens + 1)
})

test('Finance reads the customers workbook into the live list: the preview equals the server, and a second commit adds nothing', async ({ browser }) => {
  const fin = await person(browser, 'finance@demo.local')
  const { page } = fin
  await uploadPage(page)
  await page.getByRole('list', { name: 'Uploads' }).getByRole('button').filter({ hasText: 'Old customer list' }).click()
  const panel = page.getByRole('dialog', { name: /^Customer details · 1 file/ })
  const before = (await call(fin, 'GET', `/customers?q=${S}&limit=50`)).meta.total
  expect(before).toBe(0)
  const previewed = page.waitForResponse((r) => /import\/preview$/.test(r.url()) && r.request().method() === 'POST')
  await panel.getByRole('button', { name: `Read customers-${S}.xlsx into the system` }).click()
  const pv = (await (await previewed).json()).data
  const dialog = page.getByRole('dialog', { name: 'Read a spreadsheet into the system' })
  await expect(dialog.getByText('These go into your live customers')).toBeVisible()
  // What the page says is what the server counted.
  expect(pv).toMatchObject({ creates: 5, invalid: 1, updates: 0, target: 'customers' })
  await expect(dialog.getByLabel('What the check found')).toContainText(`${pv.total} rows read`)
  await expect(dialog.getByLabel('What the check found')).toContainText(`${pv.creates} new`)
  await expect(dialog.getByLabel('What the check found')).toContainText(`${pv.invalid} with problems`)
  await expect(dialog.getByLabel('What the check found')).toContainText(`${pv.duplicates} skipped`)
  const bad = pv.rows.find((r: { action: string }) => r.action === 'error')
  await expect(dialog.getByRole('region', { name: 'The rows, checked' })).toContainText(String(bad.errors[0]).replace(/Invalid input: expected \w+, received (undefined|null)/, 'this cell is empty, and a value is needed'))
  await expect(dialog.getByLabel(/^Column for /).first()).not.toHaveValue('')
  await shot(page, 'import-customers')
  await dialog.getByRole('region', { name: 'The rows, checked' }).scrollIntoViewIfNeeded()
  await shot(page, 'import-customers-rows')

  // Commit: a question first (it changes the live list), then one request however fast it is pressed.
  const commitBodies: string[] = []
  page.on('request', (q) => { if (q.method() === 'POST' && /import\/commit$/.test(q.url())) commitBodies.push(q.postData() || '') })
  await dialog.getByRole('button', { name: /^Add 5 new records/ }).click()
  const ask = page.getByRole('dialog', { name: 'Add these to your customers?' })
  await expect(ask).toBeVisible()
  expect(commitBodies).toEqual([])
  const committed = page.waitForResponse((r) => /import\/commit$/.test(r.url()))
  await ask.getByRole('button', { name: 'Add them' }).click()
  const res = await committed
  expect(res.status()).toBe(200)
  const done = (await res.json()).data
  expect(done.counts).toMatchObject({ created: pv.creates, updated: 0, invalid: pv.invalid })
  expect(commitBodies).toHaveLength(1)
  await expect(dialog.getByRole('heading', { name: 'The spreadsheet was read in' })).toBeFocused()
  await expect(dialog).toContainText(`${done.counts.created} added · ${done.counts.updated} updated · ${done.counts.skipped} skipped · ${done.counts.invalid} not read`)
  await expect(dialog.getByRole('link', { name: 'Open Customers' })).toBeVisible()
  await shot(page, 'import-result')
  // The customers are in the live list (through the API), the bad row is not.
  const live = await call(fin, 'GET', `/customers?q=${S}&limit=50`)
  expect(live.meta.total).toBe(5)
  expect(live.data.map((c: { name: string }) => c.name).sort()).toEqual(CUSTOMERS.map((c) => c.name).sort())
  // A second commit with the same choices (another window) adds nothing and says so.
  const again = await call(fin, 'POST', `/old-data/${made.customersUpload}/files/${done.fileId}/import/commit`, JSON.parse(commitBodies[0]))
  expect(again.status).toBe(200)
  expect(again.data.repeated).toBe(true)
  expect((await call(fin, 'GET', `/customers?q=${S}&limit=50`)).meta.total).toBe(5)
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(panel.getByText(/Read into Customers on/)).toBeVisible()
  // The live books are not undone from here.
  await expect(panel.getByRole('button', { name: 'Undo this import' })).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('Finance reads the invoices into the read-only register: totals from the server, live invoices untouched, an export, and an undo', async ({ browser }) => {
  const fin = await person(browser, 'finance@demo.local')
  const { page } = fin
  const docs = async () => (await call(fin, 'GET', '/billing/docs?limit=1')).meta.total as number
  const customersBefore = (await call(fin, 'GET', '/customers?limit=1')).meta.total as number
  const docsBefore = await docs()
  await uploadPage(page)
  await page.getByRole('list', { name: 'Uploads' }).getByRole('button').filter({ hasText: 'April 2019' }).click()
  const panel = page.getByRole('dialog', { name: /^Invoice · 1 file/ })
  const previewed = page.waitForResponse((r) => /import\/preview$/.test(r.url()) && r.request().method() === 'POST')
  await panel.getByRole('button', { name: `Read invoices-${S}.xlsx into the system` }).click()
  const pv = (await (await previewed).json()).data
  const dialog = page.getByRole('dialog', { name: 'Read a spreadsheet into the system' })
  await expect(dialog.getByText('The register of old records is read only', { exact: true })).toBeVisible()
  await expect(dialog).toContainText('never changes the live invoices, payments, stock, GST filings, customer balances or accounts')
  // Six rows: four new, one with a comma for a decimal point (a problem, never a guess), one repeated inside the file.
  expect(pv).toMatchObject({ total: 6, creates: 4, invalid: 1, duplicates: 1, target: 'register' })
  expect(pv.totals).toMatchObject({ count: 4, amount: 11760050, exact: true })
  await expect(dialog.getByLabel('What the check found')).toContainText('4 new')
  await expect(dialog.getByLabel('What the check found')).toContainText('1 skipped')
  await expect(dialog.getByLabel('What the check found')).toContainText('1 with problems')
  await expect(dialog.getByRole('region', { name: 'The rows, checked' })).toContainText('uses a comma as the decimal point')
  await expect(dialog).toContainText(`amount ${rupees(pv.totals.amount)}`)
  await expect(dialog.getByRole('region', { name: 'The rows, checked' })).toContainText('Repeated row · skipped')
  await shot(page, 'import-invoices')
  await dialog.getByRole('region', { name: 'The rows, checked' }).scrollIntoViewIfNeeded()
  await shot(page, 'import-invoices-rows')

  // A column fixed on the check: the page asks for a new check before anything can be added.
  await dialog.getByLabel('Column for Party').selectOption('')
  await expect(dialog.getByText('You changed something since the last check')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Add to the system' })).toBeDisabled()
  const second = page.waitForResponse((r) => /import\/preview$/.test(r.url()))
  await dialog.getByRole('button', { name: 'Check the rows', exact: true }).click()
  expect((await second).status()).toBe(200)
  await expect(dialog.getByText('You changed something since the last check')).toHaveCount(0)
  await dialog.getByLabel('Column for Party').selectOption({ label: 'Customer' })
  const third = page.waitForResponse((r) => /import\/preview$/.test(r.url()))
  await dialog.getByRole('button', { name: 'Check the rows', exact: true }).click()
  expect(((await (await third).json()).data).creates).toBe(4)

  // Commit with a double press: one request.
  let commits = 0
  page.on('request', (q) => { if (q.method() === 'POST' && /import\/commit$/.test(q.url())) commits += 1 })
  const committed = page.waitForResponse((r) => /import\/commit$/.test(r.url()))
  await dialog.getByRole('button', { name: 'Add 4 records to the register' }).dblclick()
  const done = (await (await committed).json()).data
  expect(commits).toBe(1)
  made.invoiceBatch = done.batchId
  expect(done.counts).toMatchObject({ created: 4, updated: 0, skipped: 1, invalid: 1 })
  await expect(dialog).toContainText('4 added · 0 updated · 1 skipped · 1 not read')
  await expect(dialog).toContainText(rupees(11760050))
  expect(await docs()).toBe(docsBefore)
  expect((await call(fin, 'GET', '/customers?limit=1')).meta.total).toBe(customersBefore)

  // The register: the totals on the page are the server's, for the import and for its kind.
  await dialog.getByRole('button', { name: 'See these records' }).click()
  await expect(page.getByRole('heading', { name: 'Old records', level: 2 })).toBeVisible()
  await expect(page.getByText('Showing one import only')).toBeVisible()
  await page.getByRole('radio', { name: 'Invoice', exact: true }).click()
  const api = await call(fin, 'GET', `/old-data/records?kind=invoice&batchId=${done.batchId}`)
  expect(api.meta.totals).toMatchObject({ count: 4, amount: 11760050, exact: true })
  await expect(page.getByTestId('records-count')).toHaveText('4')
  await expect(page.getByTestId('records-sum')).toHaveText(rupees(api.meta.totals.amount))
  const table = page.getByRole('table', { name: 'Old records' })
  await expect(table.locator('tbody tr')).toHaveCount(4)
  await expect(table.locator('tbody tr').filter({ hasText: `INV-${S}-1` })).toContainText('₹15,000.50')
  await expect(table.locator('tbody tr').filter({ hasText: `INV-${S}-1` })).toContainText(/5 Apr,? 2019/)
  await expect(table.locator('tbody tr').filter({ hasText: `INV-${S}-4` })).toContainText('₹1,00,000.00')
  await expect(page.getByText('A read-only register, not your live books')).toBeVisible()
  await shot(page, 'records')

  // Export: a CSV the server made, audited first, with the amounts as plain rupees.
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download as CSV' }).click()
  const file = await (await download).path()
  const csv = readFileSync(file, 'utf8')
  expect(csv.charCodeAt(0)).toBe(0xfeff)
  expect(csv).toContain(`INV-${S}-1`)
  expect(csv).toContain('15000.50')
  expect(csv).not.toMatch(/₹/)

  // Undo the whole import: its rows leave the register, the live books are as they were.
  await page.getByRole('button', { name: 'Undo this import' }).click()
  const ask = page.getByRole('dialog', { name: 'Undo this import?' })
  await expect(ask).toBeVisible()
  const undone = page.waitForResponse((r) => /\/import\/[0-9a-f]{24}$/.test(r.url()) && r.request().method() === 'DELETE')
  await ask.getByRole('button', { name: 'Undo the import' }).click()
  expect((await undone).status()).toBe(200)
  await expect(page.getByText('Showing one import only')).toHaveCount(0)
  expect((await call(fin, 'GET', `/old-data/records?kind=invoice&batchId=${done.batchId}`)).meta.totals.count).toBe(0)
  expect(await docs()).toBe(docsBefore)
  await page.getByRole('tab', { name: /^Inbox/ }).click()
  await page.getByRole('list', { name: 'Uploads' }).getByRole('button').filter({ hasText: 'April 2019' }).click()
  await expect(page.getByRole('dialog', { name: /^Invoice · 1 file/ }).getByText(/then taken back out/)).toBeVisible()
  await page.keyboard.press('Escape')
})

test('Finance reads the ledger CSV: a negative is a problem until it is accepted, then the register holds the exact debit and credit', async ({ browser }) => {
  const fin = await person(browser, 'finance@demo.local')
  const { page } = fin
  await uploadPage(page)
  await page.getByRole('list', { name: 'Uploads' }).getByRole('button').filter({ hasText: 'Main cash book' }).click()
  const panel = page.getByRole('dialog', { name: /^Ledger · 1 file/ })
  const previewed = page.waitForResponse((r) => /import\/preview$/.test(r.url()) && r.request().method() === 'POST')
  await panel.getByRole('button', { name: `Read ledger-${S}.csv into the system` }).click()
  const first = (await (await previewed).json()).data
  const dialog = page.getByRole('dialog', { name: 'Read a spreadsheet into the system' })
  expect(first).toMatchObject({ total: 3, creates: 2, invalid: 1 })
  await expect(dialog.getByRole('region', { name: 'The rows, checked' })).toContainText('negative')
  // Accept negatives: the switch asks for a new check.
  await dialog.getByRole('switch', { name: 'Accept negative debits and credits' }).click()
  await expect(dialog.getByText('You changed something since the last check')).toBeVisible()
  const second = page.waitForResponse((r) => /import\/preview$/.test(r.url()))
  await dialog.getByRole('button', { name: 'Check the rows', exact: true }).click()
  const pv = (await (await second).json()).data
  expect(pv).toMatchObject({ total: 3, creates: 3, invalid: 0 })
  expect(pv.totals).toMatchObject({ count: 3, debit: 2450050, credit: 10000000, exact: true })
  await expect(dialog).toContainText(`debit ${rupees(2450050)} · credit ${rupees(10000000)}`)
  const committed = page.waitForResponse((r) => /import\/commit$/.test(r.url()))
  await dialog.getByRole('button', { name: 'Add 3 records to the register' }).click()
  const done = (await (await committed).json()).data
  expect(done.counts).toMatchObject({ created: 3, invalid: 0 })
  await expect(dialog).toContainText(`debit ${rupees(2450050)} · credit ${rupees(10000000)}`)
  made.ledgerBatch = done.batchId
  await dialog.getByRole('button', { name: 'See these records' }).click()
  await page.getByRole('radio', { name: 'Ledger', exact: true }).click()
  const api = await call(fin, 'GET', `/old-data/records?kind=ledger&batchId=${done.batchId}`)
  expect(api.meta.totals).toMatchObject({ count: 3, debit: 2450050, credit: 10000000 })
  await expect(page.getByTestId('records-sum')).toHaveText(`debit ${rupees(api.meta.totals.debit)} · credit ${rupees(api.meta.totals.credit)}`)
  const table = page.getByRole('table', { name: 'Old records' })
  await expect(table.locator('tbody tr').filter({ hasText: `V-${S}-3` })).toContainText('−₹500.00')
  await expect(table.locator('tbody tr').filter({ hasText: `V-${S}-3` })).toContainText(/3 Apr,? 2019/)
  // The batch is shown alone until asked otherwise; the whole register has the ledger's three lines.
  await page.getByRole('button', { name: 'Show all records' }).click()
  await expect(page.getByText('Showing one import only')).toHaveCount(0)
  await shot(page, 'records-ledger')
})

test('Finance returns an upload with a reason, and the sender reads it under My uploads', async ({ browser }) => {
  const sales = await person(browser, 'sales@demo.local')
  await uploadPage(sales.page)
  await send(sales.page, 'Payment receipt', [{ name: `return-${S}.pdf`, mimeType: PDFT, buffer: pdf('return') }], { party: `Return ${S}` })
  const fin = await person(browser, 'finance@demo.local')
  const { page } = fin
  await uploadPage(page)
  await page.getByLabel('Search the uploads').fill(`Return ${S}`)
  await page.getByRole('list', { name: 'Uploads' }).getByRole('button').filter({ hasText: `Return ${S}` }).click()
  const panel = page.getByRole('dialog', { name: /^Payment receipt · 1 file/ })
  await panel.getByRole('button', { name: 'Return with a reason' }).click()
  const dialog = page.getByRole('dialog', { name: 'Return this upload' })
  const posted: string[] = []
  page.on('request', (q) => { if (q.method() === 'POST' && /\/status$/.test(q.url())) posted.push(q.postData() || '') })
  await dialog.getByLabel('Why is it returned?').fill('ab')
  await dialog.getByRole('button', { name: 'Return it' }).click()
  await expect(dialog.getByText('Say why it is returned, so the sender knows what to send instead')).toBeVisible()
  expect(posted).toEqual([])
  await shot(page, 'return-dialog')
  await dialog.getByLabel('Why is it returned?').fill('Page 2 is cut off. Please scan it again.')
  const done = page.waitForResponse((r) => /\/status$/.test(r.url()))
  await dialog.getByRole('button', { name: 'Return it' }).dblclick()
  expect((await done).status()).toBe(200)
  expect(posted).toHaveLength(1)
  await expect(panel.getByText('Returned to the sender')).toBeVisible()
  await expect(panel.getByText('Page 2 is cut off. Please scan it again.')).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Where it stands' })).toBeFocused()
  // Nothing more can be done with it: no return button, no filing, no reading.
  await expect(panel.getByRole('button', { name: 'Return with a reason' })).toHaveCount(0)
  await expect(panel.getByRole('button', { name: new RegExp(`^File return-${S}`) })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // The sender reads the reason: the tab says one was returned, the card says why, and it cannot be taken back.
  await sales.page.reload()
  // The page starts by asking who is signed in: on a busy machine that takes a while.
  await expect(sales.page.getByRole('tab', { name: 'My uploads (1 returned)' })).toBeVisible({ timeout: 20_000 })
  await sales.page.getByRole('tab', { name: /^My uploads/ }).click()
  const card = sales.page.getByRole('list', { name: 'My uploads' }).locator(':scope > li').filter({ hasText: `Return ${S}` })
  await expect(card).toContainText('Returned')
  await expect(card.getByText('Returned to you')).toBeVisible()
  await expect(card).toContainText('Page 2 is cut off. Please scan it again.')
  await expect(card.getByRole('button', { name: /^Take it back/ })).toHaveCount(0)
  await shot(sales.page, 'mine-returned')
})

test('the Super Admin has the same powers: the inbox, the archive and the register', async ({ browser }) => {
  const admin = await person(browser, 'admin@demo.local')
  const { page } = admin
  await uploadPage(page)
  const tabs = page.getByRole('tablist', { name: 'Old Data' })
  for (const name of [/^Inbox/, /^Archive$/, /^Old records$/, /^Upload$/, /^My uploads/]) await expect(tabs.getByRole('tab', { name })).toBeVisible()
  const rows = page.getByRole('list', { name: 'Uploads' }).getByRole('button')
  await expect(rows.filter({ hasText: 'Old customer list' })).toHaveCount(1)
  await rows.filter({ hasText: 'Main cash book' }).click()
  const panel = page.getByRole('dialog', { name: /^Ledger · 1 file/ })
  await expect(panel.getByText(/Read into the register of old records on/)).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Undo this import' })).toBeVisible()
  await expect(panel.getByRole('button', { name: `Open ledger-${S}.csv` })).toBeVisible()
  await page.keyboard.press('Escape')
  await tabs.getByRole('tab', { name: 'Archive', exact: true }).click()
  await page.getByLabel('Reference', { exact: true }).fill(`RC-${S}-1`)
  await expect(page.getByRole('table', { name: 'Filed papers' }).locator('tbody tr')).toHaveCount(1)
  await tabs.getByRole('tab', { name: 'Old records', exact: true }).click()
  await page.getByRole('radio', { name: 'Ledger', exact: true }).click()
  await expect(page.getByTestId('records-count')).toHaveText('3')
  const api = await call(admin, 'GET', '/old-data/records?kind=ledger')
  await expect(page.getByTestId('records-sum')).toHaveText(`debit ${rupees(api.meta.totals.debit)} · credit ${rupees(api.meta.totals.credit)}`)
})

// ----------------------------------------------- Everyone else ------------------------------------------------------------------

for (const [email, kind] of [['vendor@demo.local', 'vendor'], ['distributor@demo.local', 'distributor'], ['dealer@demo.local', 'dealer']] as const) {
  test(`a ${kind} login has no Old Data: no menu item, the address goes to the portal, no request, and the API says it does not exist`, async ({ browser }) => {
    const w = await person(browser, email)
    const { page } = w
    await expect(page.getByRole('link', { name: /Old Data/ })).toHaveCount(0)
    await page.goto('/old-data')
    await expect(page).toHaveURL(/\/portal/, { timeout: 20_000 })
    await expect(page.getByRole('heading', { name: 'Old Data' })).toHaveCount(0)
    expect(w.reqs).toEqual([])
    for (const path of ['/old-data/meta', '/old-data/mine', '/old-data', '/old-data/archive']) expect((await call(w, 'GET', path)).status, path).toBe(404)
    const sent = await w.api.request.post('/api/v1/files', { headers: { authorization: `Bearer ${await bearer(w)}` }, multipart: { purpose: 'olddata.file', file: { name: 'a.pdf', mimeType: PDFT, buffer: pdf('partner') } } })
    expect(sent.status()).toBe(403)
  })
}

for (const [email, label] of [['manager@demo.local', 'manager'], ['hr@demo.local', 'HR'], ['tech@demo.local', 'technician']] as const) {
  test(`a ${label} login can send old data but cannot handle it`, async ({ browser }) => {
    const w = await person(browser, email)
    const { page } = w
    await expect(menu(page).first()).toBeVisible()
    await menu(page).getByRole('link', { name: /^Old Data/ }).first().click()
    const tabs = page.getByRole('tablist', { name: 'Old Data' })
    await expect(tabs.getByRole('tab', { name: 'Upload', exact: true })).toBeVisible()
    await expect(tabs.getByRole('tab', { name: /^My uploads/ })).toBeVisible()
    for (const name of [/^Inbox/, /^Archive/, /^Old records/]) await expect(tabs.getByRole('tab', { name })).toHaveCount(0)
    expect(w.reqs.filter((r) => /GET \/api\/v1\/old-data(\?|$)|archive|records/.test(r))).toEqual([])
    expect((await call(w, 'GET', '/old-data')).status).toBe(403)
    expect((await call(w, 'GET', '/old-data/records')).status).toBe(403)
    // It can send: a file goes, and is theirs alone.
    const up = await send(page, 'Other', [{ name: `${label}-${S}.pdf`, mimeType: PDFT, buffer: pdf(label) }])
    expect(up.status).toBe('received')
    expect((await call(w, 'GET', '/old-data/mine')).data).toHaveLength(1)
  })
}

test('on a phone, in the dark: the camera and the gallery are offered, and nothing scrolls sideways', async ({ browser }) => {
  const { page } = await person(browser, 'sales@demo.local')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await uploadPage(page)
  await expect(page.getByRole('button', { name: 'Take a photo', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Choose photos', exact: true })).toBeVisible()
  await expect(page.locator('input[capture]')).toHaveAttribute('accept', 'image/*')
  await chooser(page).setInputFiles([
    { name: `${'L'.repeat(100)}.pdf`, mimeType: PDFT, buffer: pdf('phone') },
    { name: 'tool.exe', mimeType: 'application/octet-stream', buffer: EXE },
  ])
  await expect(page.getByRole('list', { name: 'Chosen files' }).getByRole('listitem')).toHaveCount(2)
  await expect(page.getByRole('list', { name: 'Chosen files' }).getByRole('listitem').filter({ hasText: 'tool.exe' })).toContainText('Not accepted')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  const box = await page.getByRole('list', { name: 'Chosen files' }).getByRole('listitem').first().boundingBox()
  expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  await shot(page, 'upload-files')
})

// ----------------------------------------------- Second look: windows, conflicts, the Upload tab ---------------------------------

/** What a login sends, in the page's own two steps through the API (the files, then the upload); returns the upload's id. */
async function apiUpload(w: Who, kind: string, list: { name: string; mimeType: string; buffer: Buffer }[], about: Record<string, string> = {}) {
  const ids: string[] = []
  for (const f of list) {
    const r = await w.api.request.post('/api/v1/files', { headers: { authorization: `Bearer ${await bearer(w)}` }, multipart: { purpose: 'olddata.file', name: f.name, file: f } })
    expect(r.ok(), `file ${f.name}`).toBeTruthy()
    ids.push((await r.json()).data.id)
  }
  const made = await call(w, 'POST', '/old-data', { kind, fileIds: ids, ...about })
  expect(made.status).toBe(201)
  return made.data.id as string
}
const inboxRow = (page: Page, text: string) => page.getByRole('list', { name: 'Uploads' }).getByRole('button').filter({ hasText: text }).first()
async function openUpload(page: Page, text: string) {
  await page.getByLabel('Search the uploads').fill(text)
  await inboxRow(page, text).click()
}

test('a window that closes gives focus back to the control that opened it (Cancel, Escape and the X)', async ({ browser }) => {
  const sales = await person(browser, 'sales@demo.local')
  const fin = await person(browser, 'finance@demo.local')
  const party = `Focus paper ${S}`
  const sheetParty = `Focus sheet ${S}`
  await apiUpload(sales, 'receipt', [{ name: `focus-${S}.pdf`, mimeType: PDFT, buffer: pdf('focus') }], { partyName: party })
  await apiUpload(sales, 'customer', [{ name: `focus-customers-${S}.csv`, mimeType: 'text/csv', buffer: Buffer.from(`Name,Phone\nFocus Cust ${S},9${S}555\n`) }], { partyName: sheetParty })
  const { page } = fin
  await uploadPage(page)

  // A paper: the filing window and the return window.
  await openUpload(page, `${party}`)
  const panel = page.getByRole('dialog', { name: /^Payment receipt · 1 file/ })
  await expect(panel).toBeVisible()
  // The panel under a window is hidden from the accessibility tree while the window is open, so it is found here by its title, not by its role.
  const beneath = (title: RegExp) => page.locator('[role="dialog"]').filter({ hasText: title })
  const windows: [string, string][] = [
    [`File focus-${S}.pdf`, 'File this paper'],
    ['Return with a reason', 'Return this upload'],
  ]
  for (const [opener, name] of windows) {
    const button = panel.getByRole('button', { name: opener })
    for (const how of ['Cancel', 'Escape', 'the X'] as const) {
      await button.click()
      const dlg = page.getByRole('dialog', { name })
      await expect(dlg).toBeVisible()
      if (how === 'Cancel') await dlg.getByRole('button', { name: 'Cancel' }).click()
      else if (how === 'Escape') {
        // A window is the top layer once the panel under it has stopped taking the pointer: an Escape before that closes the panel instead (a person is not that quick).
        await expect(beneath(/Payment receipt · 1 file/)).toHaveCSS('pointer-events', 'none')
        await page.keyboard.press('Escape')
      }
      else await dlg.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(dlg).toBeHidden()
      await expect(button, `${name}: closed with ${how}`).toBeFocused()
    }
  }
  // The panel itself gives focus back to the row that opened it.
  await expect(beneath(/Payment receipt · 1 file/)).toHaveCSS('pointer-events', 'auto')
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(inboxRow(page, party)).toBeFocused()

  // A spreadsheet: the reading window.
  await openUpload(page, sheetParty)
  const sheetPanel = page.getByRole('dialog', { name: /^Customer details · 1 file/ })
  const read = sheetPanel.getByRole('button', { name: `Read focus-customers-${S}.csv into the system` })
  for (const how of ['Cancel', 'Escape', 'the X'] as const) {
    await read.click()
    const dlg = page.getByRole('dialog', { name: 'Read a spreadsheet into the system' })
    await expect(dlg.getByLabel('What the check found')).toBeVisible()
    if (how === 'Cancel') await dlg.getByRole('button', { name: 'Cancel' }).click()
    else if (how === 'Escape') {
      await expect(beneath(/Customer details · 1 file/)).toHaveCSS('pointer-events', 'none')
      await page.keyboard.press('Escape')
    } else await dlg.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(dlg).toBeHidden()
    await expect(read, `reading window: closed with ${how}`).toBeFocused()
  }
  await expect(beneath(/Customer details · 1 file/)).toHaveCSS('pointer-events', 'auto')
  await page.keyboard.press('Escape')
})

test('a second session changes the upload: the panel and the reading window say how it stands now', async ({ browser }) => {
  const sales = await person(browser, 'sales@demo.local')
  const a = await person(browser, 'finance@demo.local')
  const b = await person(browser, 'admin@demo.local')
  const { page } = a
  const conflict = await apiUpload(sales, 'other', [{ name: `c1-${S}.pdf`, mimeType: PDFT, buffer: pdf('c1') }], { partyName: `Conflict ${S}` })
  const race = await apiUpload(sales, 'invoice', [{ name: `race-${S}.xlsx`, mimeType: XLSX, buffer: sheetFile([['Invoice No', 'Date', 'Customer', 'Amount'], [`R-${S}`, '05/04/2019', 'Race Co', 100]]) }], { partyName: `Race ${S}` })
  const gone = await apiUpload(sales, 'other', [{ name: `c3-${S}.pdf`, mimeType: PDFT, buffer: pdf('c3') }], { partyName: `Gone ${S}` })
  await uploadPage(page)

  // B returns the upload while A has the return window open: A is told, and the panel behind stops offering what can no longer be done.
  await openUpload(page, `Conflict ${S}`)
  const panel = page.getByRole('dialog', { name: /^Other · 1 file/ })
  await panel.getByRole('button', { name: 'Return with a reason' }).click()
  expect((await call(b, 'POST', `/old-data/${conflict}/status`, { status: 'returned', reason: 'Returned by the other session' })).status).toBe(200)
  const ask = page.getByRole('dialog', { name: 'Return this upload' })
  await ask.getByLabel('Why is it returned?').fill('My reason, a moment too late')
  await ask.getByRole('button', { name: 'Return it' }).click()
  await expect(ask.getByRole('alert')).toContainText('already returned')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(panel.getByText('Returned to the sender')).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Return with a reason' })).toHaveCount(0)
  await expect(panel.getByRole('button', { name: `File c1-${S}.pdf` })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // B returns an upload while A has its spreadsheet window open and presses Add (on a phone): the refusal is in view, the window still works,
  // and it does not turn into "cannot be read" with an offer to file what can no longer be filed.
  await page.getByLabel('Search the uploads').fill(`Race ${S}`)
  await inboxRow(page, `Race ${S}`).click()
  const racePanel = page.getByRole('dialog', { name: /^Invoice · 1 file/ })
  await racePanel.getByRole('button', { name: `Read race-${S}.xlsx into the system` }).click()
  const dlg = page.getByRole('dialog', { name: 'Read a spreadsheet into the system' })
  await expect(dlg.getByLabel('What the check found')).toBeVisible()
  expect((await call(b, 'POST', `/old-data/${race}/status`, { status: 'returned', reason: 'Returned by the other session' })).status).toBe(200)
  await page.setViewportSize({ width: 390, height: 844 })
  await dlg.getByRole('button', { name: /^Add 1 record to the register/ }).click()
  const refusal = dlg.getByRole('alert').filter({ hasText: 'returned to its sender' })
  await expect(refusal).toBeVisible()
  const at = (await refusal.boundingBox())!
  const frame = (await dlg.boundingBox())!
  expect(at.y, 'the refusal is below the top of the window').toBeGreaterThanOrEqual(frame.y)
  expect(at.y + at.height, 'the refusal is above the bottom of the screen').toBeLessThanOrEqual(844)
  await expect(dlg.getByText('cannot be read')).toHaveCount(0)
  await expect(dlg.getByText('can still be filed')).toHaveCount(0)
  await expect(dlg.getByLabel('What the check found')).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
  await dlg.getByRole('button', { name: 'Cancel' }).click()
  await expect(racePanel.getByText('Returned to the sender')).toBeVisible()
  await expect(racePanel.getByRole('button', { name: `Read race-${S}.xlsx into the system` })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // The sender takes an upload back while A has it open: A is told it is gone, and the list no longer has it.
  await page.getByLabel('Search the uploads').fill(`Gone ${S}`)
  await inboxRow(page, `Gone ${S}`).click()
  const gonePanel = page.getByRole('dialog', { name: /^Other · 1 file/ })
  await expect(gonePanel.getByRole('button', { name: 'Mark as in review' })).toBeVisible()
  expect((await call(sales, 'POST', `/old-data/${gone}/withdraw`)).status).toBe(200)
  await gonePanel.getByRole('button', { name: 'Mark as in review' }).click()
  await expect(gonePanel.getByText('This upload is no longer there')).toBeVisible()
  await expect(gonePanel.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(inboxRow(page, `Gone ${S}`)).toHaveCount(0)
  forgive(/http 404 GET \/api\/v1\/old-data\/[0-9a-f]{24}$/)
  forgive(/http 404 POST \/api\/v1\/old-data\/[0-9a-f]{24}\/status/)
  forgive(/http 409 /)
})

test('a workbook the server cannot read is said once, with nothing to add; a hiccup offers Try again', async ({ browser }) => {
  const sales = await person(browser, 'sales@demo.local')
  const fin = await person(browser, 'finance@demo.local')
  const { page } = fin
  const wide = sheetFile([['Invoice No', 'Date', 'Customer', 'Amount', ...Array.from({ length: 62 }, (_, i) => `Extra ${i}`)], [`W-${S}`, '05/04/2019', 'Wide Co', 100, ...Array.from({ length: 62 }, (_, i) => `v${i}`)]])
  await apiUpload(sales, 'invoice', [{ name: `wide-${S}.xlsx`, mimeType: XLSX, buffer: wide }], { partyName: `Wide ${S}` })
  await apiUpload(sales, 'customer', [{ name: `hiccup-${S}.csv`, mimeType: 'text/csv', buffer: Buffer.from(`Name,Phone\nHiccup ${S},9${S}777\n`) }], { partyName: `Hiccup ${S}` })
  await uploadPage(page)
  await openUpload(page, `Wide ${S}`)
  const panel = page.getByRole('dialog', { name: /^Invoice · 1 file/ })
  await panel.getByRole('button', { name: `Read wide-${S}.xlsx into the system` }).click()
  const dlg = page.getByRole('dialog', { name: 'Read a spreadsheet into the system' })
  await expect(dlg.getByRole('alert')).toContainText('more than 60 columns')
  // The server's words already say it can be filed: the page does not say it twice, and has no button that adds nothing.
  expect((await dlg.innerText()).match(/can still be filed/gi)).toHaveLength(1)
  await expect(dlg.getByRole('button', { name: /^Add/ })).toHaveCount(0)
  await expect(dlg.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  await shot(page, 'import-unreadable')
  await dlg.getByRole('button', { name: 'Close', exact: true }).first().click()
  await page.keyboard.press('Escape')

  // One failure of the moment: the window says so and offers Try again, which works.
  await openUpload(page, `Hiccup ${S}`)
  const csvPanel = page.getByRole('dialog', { name: /^Customer details · 1 file/ })
  let failed = false
  await page.route(/\/files\/[0-9a-f]{24}\/sheets$/, (route) => {
    if (failed) return route.continue()
    failed = true
    return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'BROKEN', message: 'The file store is not answering. Try again in a moment.' } }) })
  })
  await csvPanel.getByRole('button', { name: `Read hiccup-${S}.csv into the system` }).click()
  const again = page.getByRole('dialog', { name: 'Read a spreadsheet into the system' })
  await expect(again.getByRole('alert')).toContainText('The file store is not answering')
  await expect(again.getByText('The spreadsheet could not be opened just now')).toBeVisible()
  await again.getByRole('button', { name: 'Try again' }).click()
  await expect(again.getByLabel('What the check found')).toBeVisible()
  await page.unroute(/\/files\/[0-9a-f]{24}\/sheets$/)
  forgive(/http 500 GET \/api\/v1\/old-data\/[0-9a-f]{24}\/files\/[0-9a-f]{24}\/sheets/)
  forgive(/http 422 GET \/api\/v1\/old-data\/[0-9a-f]{24}\/files\/[0-9a-f]{24}\/sheets/)
  await again.getByRole('button', { name: 'Cancel' }).click()
  await page.keyboard.press('Escape')
})

test('the Upload tab: headings in order, a file dropped beside the zone is taken, none is added while sending, the result takes focus', async ({ browser }) => {
  const { page } = await person(browser, 'sales@demo.local')
  await uploadPage(page)
  await expect(page.getByRole('button', { name: /Choose files, or drop them here/ })).toBeVisible()
  // h1, then h2, then h3: no level is skipped.
  const levels = await page.evaluate(() => [...document.querySelectorAll('main h1, main h2, main h3')].filter((h) => !h.closest('[hidden]')).map((h) => Number(h.tagName[1])))
  expect(levels[0]).toBe(1)
  levels.slice(1).forEach((l, i) => expect(l, `heading ${i + 2} follows ${levels[i]}`).toBeLessThanOrEqual(levels[i] + 1))
  await expect(page.getByRole('heading', { name: 'Send old data', level: 2 })).toBeVisible()

  // A file dropped beside the zone would be opened by the browser, in place of the page: it is taken instead (once).
  const beside = await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.items.add(new File(['%PDF-1.4 beside'], 'beside.pdf', { type: 'application/pdf' }))
    const over = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })
    document.querySelector('main')!.dispatchEvent(over)
    const drop = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })
    document.querySelector('main')!.dispatchEvent(drop)
    return { over: over.defaultPrevented, drop: drop.defaultPrevented }
  })
  expect(beside).toEqual({ over: true, drop: true })
  const list = page.getByRole('list', { name: 'Chosen files' })
  await expect(list.getByRole('listitem')).toHaveCount(1)
  await page.evaluate(() => {
    const zone = [...document.querySelectorAll('button')].find((b) => /drop them here/.test(b.textContent || ''))!
    const dt = new DataTransfer()
    dt.items.add(new File(['%PDF-1.4 zone'], 'zone.pdf', { type: 'application/pdf' }))
    zone.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  })
  await expect(list.getByRole('listitem')).toHaveCount(2)
  await page.waitForTimeout(400)
  await expect(list.getByRole('listitem')).toHaveCount(2)
  await page.getByRole('button', { name: 'Remove zone.pdf' }).click()

  // While the files are on their way, nothing can be added to the list (it would be cleared with the upload).
  await page.getByRole('radio', { name: 'Other', exact: true }).click()
  let release: () => void = () => undefined
  const gate = new Promise<void>((r) => (release = r))
  await page.route('**/api/v1/files', async (route) => {
    if (route.request().method() === 'POST') await gate
    await route.continue()
  })
  await sendButton(page, 1).click()
  await expect(page.getByRole('button', { name: 'Sending…' })).toBeVisible()
  await chooser(page).setInputFiles({ name: 'late.pdf', mimeType: PDFT, buffer: pdf('late') })
  await expect(page.getByText(/cannot be added while the others are being sent/)).toBeVisible()
  await expect(list.getByRole('listitem')).toHaveCount(1)
  release()
  const done = page.getByRole('heading', { name: /^Sent: 1 file received as “Other”/ })
  await expect(done).toBeVisible()
  await expect(done).toBeFocused()
  await page.unroute('**/api/v1/files')
})

test('a hostile workbook: a cell too long is refused in the server\'s words, a huge cell and formulas stay plain text, and nothing private or untrue is on the screen, in the title, the address or the storage', async ({ browser }) => {
  const sales = await person(browser, 'sales@demo.local')
  const fin = await person(browser, 'finance@demo.local')
  const { page } = fin
  const MARK = `Zq${S}`
  const formulas = [`=HYPERLINK("http://evil.example/${S}","open")`, `+cmd|' /c calc'!A1`, '-2+3', '@SUM(1+1)']
  await apiUpload(sales, 'customer', [{ name: `toolong-${S}.xlsx`, mimeType: XLSX, buffer: sheetFile([['Name', 'Phone'], [`${MARK} ${'x'.repeat(40_000)}`, `9${S}881`]]) }], { partyName: `${MARK} too long` })
  await apiUpload(sales, 'invoice', [{
    name: `hostile-${S}.xlsx`,
    mimeType: XLSX,
    buffer: sheetFile([['Invoice No', 'Date', 'Customer', 'Amount'], [`HX-${S}-1`, '05/04/2019', `${MARK} ${'L'.repeat(30_000)}`, '1,000.00'], ...formulas.map((f, i) => [`HX-${S}-${i + 2}`, '06/04/2019', f, 10 + i])]),
  }], { partyName: `${MARK} formulas` })
  // Words the screens of Old Data must never say: nothing here reads a picture or a paper, scans for viruses, or tells anyone by e-mail, SMS or WhatsApp.
  const CLAIMS = /\bOCR\b|virus|malware|antivirus|\bAI\b|artificial intelligence|machine learning|read automatically|extracted automatically|by e-?mail|by SMS|by WhatsApp|via (e-?mail|SMS|WhatsApp)|e-?mailed|texted/i
  const claims: string[] = []
  const said = async (p: Page, where: string) => {
    const text = [await p.locator('main').innerText(), ...(await p.getByRole('dialog').allInnerTexts())].join('\n')
    const hit = text.match(CLAIMS)
    if (hit) claims.push(`${where}: "${hit[0]}"`)
  }

  // The sender's screens say what the server allows, in its numbers, and claim nothing more.
  await uploadPage(sales.page)
  const meta = (await call(sales, 'GET', '/old-data/meta')).data
  await expect(sales.page.getByText(`Up to ${meta.limits.files} files in one upload, each up to ${meta.limits.fileBytes / 1024 / 1024} MB.`)).toBeVisible()
  await said(sales.page, 'the Upload tab')
  await sales.page.getByRole('tab', { name: /^My uploads/ }).click()
  await said(sales.page, 'My uploads')

  // A cell longer than any cell can be: the server's words, and nothing to add.
  await uploadPage(page)
  await openUpload(page, `${MARK} too long`)
  await page.getByRole('dialog', { name: /^Customer details · 1 file/ }).getByRole('button', { name: `Read toolong-${S}.xlsx into the system` }).click()
  const dlg = page.getByRole('dialog', { name: 'Read a spreadsheet into the system' })
  await expect(dlg.getByRole('alert')).toContainText('more than 32,767 characters')
  await expect(dlg.getByRole('alert')).toContainText('Shorten the text in that cell')
  expect((await dlg.innerText()).match(/can still be filed/gi)).toHaveLength(1)
  await expect(dlg.getByRole('button', { name: /^Add/ })).toHaveCount(0)
  await said(page, 'the cell that is too long')
  await shot(page, 'import-cell-too-long')
  await dlg.getByRole('button', { name: 'Close', exact: true }).first().click()
  await page.keyboard.press('Escape')
  forgive(/http 422 GET \/api\/v1\/old-data\/[0-9a-f]{24}\/files\/[0-9a-f]{24}\/sheets/)

  // A workbook with a 30,000-character cell and four cells that a spreadsheet would run: the window stays the size it was, and they are only text.
  await openUpload(page, `${MARK} formulas`)
  const previewed = page.waitForResponse((r) => /import\/preview$/.test(r.url()) && r.request().method() === 'POST')
  const looked = page.waitForResponse((r) => /\/files\/[0-9a-f]{24}\/sheets$/.test(r.url()) && r.request().method() === 'GET')
  await page.getByRole('dialog', { name: /^Invoice · 1 file/ }).getByRole('button', { name: `Read hostile-${S}.xlsx into the system` }).click()
  expect((await (await looked).text()).length, 'the look at the sheet does not carry the 30,000 characters of the cell back').toBeLessThan(20_000)
  const pv = (await (await previewed).json()).data
  expect(pv).toMatchObject({ total: 5, creates: 5, invalid: 0, target: 'register' })
  expect(JSON.stringify(pv).length, 'the check does not carry the 30,000 characters of the cell back').toBeLessThan(20_000)
  const dialog = page.getByRole('dialog', { name: 'Read a spreadsheet into the system' })
  await expect(dialog.getByLabel('What the check found')).toContainText('5 new')
  const rows = dialog.getByRole('region', { name: 'The rows, checked' })
  await expect(rows).toContainText('cut to 120 characters')
  await expect(rows).toContainText('=HYPERLINK(')
  expect(await dialog.locator('a[href*="evil.example"], img[src*="evil.example"], iframe, form, [onclick]').count()).toBe(0)
  expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true)
  await said(page, 'the hostile check')
  await shot(page, 'import-hostile')
  const committed = page.waitForResponse((r) => /import\/commit$/.test(r.url()))
  await dialog.getByRole('button', { name: 'Add 5 records to the register' }).click()
  const done = (await (await committed).json()).data
  expect(done.counts).toMatchObject({ created: 5, invalid: 0 })
  await said(page, 'the hostile result')
  await dialog.getByRole('button', { name: 'See these records' }).click()
  await expect(page.getByRole('heading', { name: 'Old records', level: 2 })).toBeVisible()
  await expect(page.getByRole('table', { name: 'Old records' }).locator('tbody tr')).toHaveCount(5)
  await said(page, 'Old records')

  // The download: every cell that a spreadsheet would read as a formula has a quote in front, in every column.
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download as CSV' }).click()
  const csv = readFileSync(await (await download).path(), 'utf8')
  for (const f of formulas) expect(csv).toContain(`'${f.replace(/"/g, '""')}`)
  const cells = csv.replace(/^\uFEFF/, '').split(/\r\n/).slice(1).filter(Boolean).flatMap((line) => (line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"')))
  expect(cells.filter((c) => /^[=+\-@\t\r]/.test(c) && !/^-?\d+(\.\d+)?$/.test(c))).toEqual([])

  // The archive and the inbox, for the same claims.
  await page.getByRole('tab', { name: /^Archive/ }).click()
  await said(page, 'the Archive')
  await page.getByRole('tab', { name: /^Inbox/ }).click()
  await said(page, 'the Inbox')
  expect(claims).toEqual([])

  // Nothing typed into an upload is in the title, the address, or anything the browser keeps.
  for (const w of [fin, sales]) {
    const leaks = await w.page.evaluate((mark) => {
      const out: string[] = []
      if (document.title.includes(mark)) out.push('the title')
      if (location.href.includes(mark)) out.push('the address')
      for (const [name, store] of [['localStorage', localStorage], ['sessionStorage', sessionStorage]] as const) {
        for (let i = 0; i < store.length; i += 1) {
          const key = store.key(i) as string
          if (`${key}=${store.getItem(key)}`.includes(mark)) out.push(`${name} ${key}`)
        }
      }
      return out
    }, MARK)
    expect(leaks, w.email).toEqual([])
    // The service worker keeps the app's shell and its files, never an answer of the API.
    const stored = await w.page.evaluate(async (mark) => {
      const hit: string[] = []
      for (const name of await caches.keys()) {
        const store = await caches.open(name)
        for (const req of await store.keys()) {
          const res = await store.match(req)
          const text = res ? await res.text().catch(() => '') : ''
          if (req.url.includes('/api/') || text.includes(mark)) hit.push(req.url)
        }
      }
      return hit
    }, MARK)
    expect(stored, `${w.email}: what the browser keeps of the API`).toEqual([])
  }
})
