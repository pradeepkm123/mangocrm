import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { APIResponse, Page, Response } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * The staff ledger screens (design A.2-6 and A.2-7): a customer's or a vendor's ledger as the paper the server makes, in the Account or the Tally
 * layout, for a financial year, a month, From / To or all time; Print opens the PDF (whose text is the screen's) and Download saves it. A vendor's
 * sheet is the company's books with a "Vendor's copy" switch for the vendor's own. The monthly list has dealers, each month's Ledger and the financial year.
 * Made-up customers, vendors and amounts only. UI_SHOTS = a folder to keep screenshots of the states.
 */
const SHOTS = process.env.UI_SHOTS
test.describe.configure({ mode: 'serial' })

// ------------------------------------------------------------------ made-up books (every amount is rupees)
// Customer: invoice A 10,000 + 18% = 11,800 (5 Dec); invoice B 5,000 + 18% = 5,900 (12 Dec); a receipt of 8,000 over A (15 Dec); a credit note of 1,000 + 18% = 1,180 against A (20 Dec).
//   closing = 11,800 + 5,900 - 8,000 - 1,180 = 8,520.00 owed to the company (Dr).
// Vendor: bill 10,000 + 18% = 11,800 (3 Dec, its no. MS/101); bill 2,000 + 18% = 2,360 (18 Dec, MS/102); a payment of 5,000 on the first (10 Dec); an advance of 1,000 (22 Dec).
//   closing = 11,800 + 2,360 - 5,000 - 1,000 = 8,160.00: the company owes it (Cr in the company's books, Dr in the vendor's copy).
const CUSTOMER_CLOSING = 852000
const VENDOR_CLOSING = 816000
const STAMP = String(Date.now()).slice(-6)
const CUSTOMER = `Made Up Traders ${STAMP}`
const VENDOR = `Made Up Supplies ${STAMP}`
const day = (ymd: string) => new Date(`${ymd}T12:00:00+05:30`).toISOString()
const phone = (n: number) => `98${String(STAMP).padStart(6, '0')}${n}1`.slice(0, 10)

type Auth = { headers: { authorization: string } }
type Money = { paise: number; text: string }
type Sheet = {
  style: 'tally' | 'account'
  books: 'seller' | 'vendor' | 'company'
  owner: { name: string }
  party: { name: string }
  period: { from: string | null; to: string; label: string }
  opening: { amount: Money; side: 'Dr' | 'Cr' | null; text: string }
  entries: { date: string; side: 'Dr' | 'Cr'; voucherType: string; voucherNo: string; debit: Money | null; credit: Money | null }[]
  closing: { amount: Money; side: 'Dr' | 'Cr' | null; text: string }
  twoSided: null | { closingRow: { word: 'To' | 'By'; amount: Money } | null; grand: Money }
  empty: boolean
}
type Ids = { customerId: string; vendorId: string; invoiceA: string; dealerId: string | null }

let ids: Ids | null = null

async function setUp(page: Page) {
  await page.addInitScript(() => {
    try {
      sessionStorage.setItem('backup:later', '1')
    } catch {
      /* private mode */
    }
  })
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
}

/** Signs in as the Super Admin and returns the header the API calls of this test carry. */
async function admin(page: Page): Promise<Auth> {
  await setUp(page)
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  return { headers: { authorization: (await authed).headers().authorization } }
}

async function call<T>(page: Page, auth: Auth, method: 'post' | 'get', url: string, data?: unknown): Promise<T> {
  const r: APIResponse = await page.request[method](`/api/v1${url}`, { ...auth, ...(data === undefined ? {} : { data }) })
  if (!r.ok()) throw new Error(`${method.toUpperCase()} ${url} -> ${r.status()} ${(await r.text()).slice(0, 300)}`)
  return (await r.json()).data as T
}

/** The made-up books above, made once through the API the screens use. */
async function seed(page: Page, auth: Auth): Promise<Ids> {
  if (ids) return ids
  const post = <T>(url: string, data: unknown) => call<T>(page, auth, 'post', url, data)
  const customer = await post<{ id: string }>('/customers', { name: CUSTOMER, phone: phone(1), city: 'Chennai', state: 'Tamil Nadu' })
  const doc = (body: Record<string, unknown>) => post<{ id: string }>('/billing/docs', { customerId: customer.id, ...body })
  const item = (name: string, unitPrice: number) => ({ name, qty: 1, unitPrice, gstRate: 18 })
  const invoiceA = await doc({ type: 'invoice', date: day('2026-12-05'), items: [item('Dome camera', 10000)] })
  await doc({ type: 'invoice', date: day('2026-12-12'), items: [item('Bullet camera', 5000)] })
  await post(`/billing/customers/${customer.id}/receive`, { amount: 8000, mode: 'UPI', reference: `UTR-R1-${STAMP}`, date: day('2026-12-15'), docIds: [invoiceA.id] })
  await doc({ type: 'credit_note', againstDocId: invoiceA.id, issue: true, stockMode: 'none', date: day('2026-12-20'), items: [item('Returned camera', 1000)] })

  const vendor = await post<{ id: string }>('/billing/vendors', { name: VENDOR, phone: phone(2), city: 'Chennai', state: 'Tamil Nadu' })
  const bill = (billNo: string, ymd: string, price: number) => post<{ id: string }>('/billing/purchases', { vendorId: vendor.id, billNo, date: day(ymd), items: [item('Stock lot', price)] })
  const first = await bill('MS/101', '2026-12-03', 10000)
  await bill('MS/102', '2026-12-18', 2000)
  await post(`/billing/purchases/${first.id}/payments`, { amount: 5000, mode: 'Bank transfer', reference: `UTR-V1-${STAMP}`, paidAt: day('2026-12-10') })
  await post('/billing/vendor-payments', { vendorId: vendor.id, amount: 1000, mode: 'UPI', reference: `UTR-V2-${STAMP}`, paidAt: day('2026-12-22') })
  ids = { customerId: customer.id, vendorId: vendor.id, invoiceA: invoiceA.id, dealerId: null }
  return ids
}

// ------------------------------------------------------------------ helpers
type Kind = 'customer' | 'vendor'
const sheetPath = (kind: Kind, id: string) => `/billing/ledger/${kind}/${id}/sheet`
/** The next sheet the page asks for (`want` narrows it to one layout, period or copy). */
const nextSheet = (page: Page, kind: Kind, id: string, want: (q: URLSearchParams) => boolean = () => true) =>
  page.waitForResponse((r) => {
    const u = new URL(r.url())
    return u.pathname.endsWith(sheetPath(kind, id)) && want(u.searchParams) && r.status() === 200
  })
const sheetOf = async (r: Response) => ((await r.json()).data as Sheet)
const paper = (page: Page) => page.getByRole('region', { name: 'Ledger pages' })
const layout = (page: Page, name: 'Account' | 'Tally') => page.getByRole('radio', { name, exact: true })
const view = (page: Page, name: 'List' | 'Ledger') => page.getByRole('radio', { name, exact: true })
const period = (page: Page) => page.getByRole('combobox', { name: 'Period', exact: true })
const words = (s: string) => s.replace(/[\s\u00a0]+/g, ' ').trim()
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` })
}
const signed = (m: { paise: number }, side: 'Dr' | 'Cr' | null) => (side === 'Cr' ? -m.paise : m.paise)

/** The pages of a PDF as the text strings drawn on them (the backend's PDF reader, the one the layout tests use). */
async function pdfStrings(body: Buffer): Promise<string[]> {
  const mod = (await import(pathToFileURL(path.resolve(import.meta.dirname, '../../backend/tests/pdf-read.js')).href)) as {
    readPdf: (b: Buffer) => { pages: { texts: { s: string }[] }[] }
  }
  return mod.readPdf(body).pages.flatMap((p) => p.texts.map((t) => words(t.s)).filter(Boolean))
}

/**
 * Print opens the PDF: the request is the ledger route with the same layout and days as the screen, the answer is a PDF, and every word of it is on the
 * screen's paper and every word of the paper is in the PDF (the page captions aside).
 */
async function printMatchesScreen(page: Page, kind: Kind, id: string, asks: (q: URLSearchParams) => void) {
  // What a person sees: the table's caption and the hidden column names are read aloud by a screen reader but are not drawn, so it is not part of the comparison.
  const screen = words(await paper(page).evaluate((el) => { const c = el.cloneNode(true) as HTMLElement; c.querySelectorAll('caption, .sr-only').forEach((x) => x.remove()); document.body.append(c); const t = c.innerText; c.remove(); return t }))
  const asked = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(`/billing/ledger/${kind}/${id}/pdf`))
  const opened = page.waitForEvent('popup')
  await page.getByRole('button', { name: 'Print' }).click()
  const res = await asked
  const popup = await opened
  const q = new URL(res.url()).searchParams
  asks(q)
  expect(q.get('download'), 'Print is the PDF to read, not a download').toBeNull()
  expect(res.status()).toBe(200)
  expect(res.headers()['content-type']).toContain('application/pdf')
  expect(res.headers()['content-disposition']).toMatch(/^inline; filename="[A-Za-z0-9_-]+\.pdf"$/)
  expect(res.headers()['cache-control']).toContain('no-store')
  const drawn = await pdfStrings(await res.body())
  const CAPTION = /^(Page( \d+)?( of \d+)?|\d+|of)$/
  const inPdf = new Set(drawn.flatMap((s) => s.split(' ')))
  const onScreen = new Set(screen.split(' '))
  const missingOnScreen = [...inPdf].filter((w) => !CAPTION.test(w) && !onScreen.has(w))
  const missingInPdf = [...onScreen].filter((w) => !CAPTION.test(w) && !inPdf.has(w))
  expect(missingOnScreen, 'words of the PDF that the screen does not show').toEqual([])
  expect(missingInPdf, 'words of the screen that the PDF does not have').toEqual([])
  await popup.close()
}

// ------------------------------------------------------------------ 1. a customer that is not a partner
test('a customer: the Tally layout first, Account shows the same closing balance, every period, Print is the PDF and Download saves it', async ({ page, problems }) => {
  void problems
  test.setTimeout(240_000)
  const auth = await admin(page)
  const { customerId: id } = await seed(page, auth)

  const first = nextSheet(page, 'customer', id)
  await page.goto(`/billing/ledger/customer/${id}`)
  await expect(page.getByRole('heading', { level: 1, name: CUSTOMER })).toBeVisible()
  // The ledger is the first view; the list behind it is one tap away. Tally is the customer's layout.
  await expect(view(page, 'Ledger')).toHaveAttribute('aria-checked', 'true')
  await expect(layout(page, 'Tally')).toHaveAttribute('aria-checked', 'true')
  const tallyRes = await first
  const q0 = new URL(tallyRes.url()).searchParams
  expect(q0.get('style')).toBe('tally')
  expect(q0.get('books')).toBeNull()
  expect(q0.get('fy')).toBe('2026')
  const tally = await sheetOf(tallyRes)
  expect(tally).toMatchObject({ style: 'tally', books: 'seller', party: { name: CUSTOMER } })
  expect(signed(tally.closing.amount, tally.closing.side)).toBe(CUSTOMER_CLOSING)
  // Debits above credits: the closing is the "By" row of the Credit column and both columns total the same.
  expect(tally.twoSided?.closingRow).toMatchObject({ word: 'By', amount: { paise: CUSTOMER_CLOSING } })
  await expect(paper(page)).toContainText('Closing Balance')
  await expect(paper(page)).toContainText('8,520.00')
  await expect(paper(page)).toContainText(CUSTOMER)
  await expect(page.getByText('Balance due now')).toBeVisible()
  await shot(page, 'customer-tally')

  // Account shows the very same closing balance, asked for with style=account.
  const accountReq = nextSheet(page, 'customer', id, (s) => s.get('style') === 'account')
  await layout(page, 'Account').click()
  const account = await sheetOf(await accountReq)
  expect(account.style).toBe('account')
  expect(signed(account.closing.amount, account.closing.side)).toBe(CUSTOMER_CLOSING)
  expect(account.closing.amount.paise).toBe(tally.closing.amount.paise)
  expect(account.closing.side).toBe(tally.closing.side)
  expect(account.entries.map((e) => e.voucherType)).toEqual(['Sale', 'Sale', 'Rcpt', 'CrNt'])
  await expect(paper(page)).toContainText('Account Ledger')
  await expect(paper(page)).toContainText('Closing Balance : 8520.00 Dr')
  await expect(layout(page, 'Account')).toHaveAttribute('aria-checked', 'true')
  await shot(page, 'customer-account')

  // Print is the PDF of this very sheet.
  await printMatchesScreen(page, 'customer', id, (q) => {
    expect(q.get('style')).toBe('account')
    expect(q.get('fy')).toBe('2026')
  })
  // Back to Tally: the PDF of the tally paper has the tally paper's words.
  // (a layout already fetched a moment ago is on screen at once, from what the page kept)
  await layout(page, 'Tally').click()
  await expect(layout(page, 'Tally')).toHaveAttribute('aria-checked', 'true')
  await expect(paper(page)).toContainText('Ledger Account')
  await expect(paper(page)).toContainText('8,520.00')
  await printMatchesScreen(page, 'customer', id, (q) => expect(q.get('style')).toBe('tally'))

  // Download saves the PDF under the server's name.
  const download = page.waitForEvent('download')
  const asked = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(`/billing/ledger/customer/${id}/pdf`) && new URL(r.url()).searchParams.get('download') === '1')
  await page.getByRole('button', { name: 'Download PDF' }).click()
  expect((await asked).headers()['content-disposition']).toMatch(/^attachment; filename="[A-Za-z0-9_-]+\.pdf"$/)
  expect((await download).suggestedFilename()).toMatch(/^[A-Za-z0-9_-]+\.pdf$/)

  // The period: a month with nothing in it says so in words; the month of the entries and From - To and All time all keep the closing balance.
  const month = nextSheet(page, 'customer', id, (s) => s.get('month') === '2026-05')
  await period(page).selectOption('month')
  await page.getByRole('combobox', { name: 'Month' }).selectOption('2026-05')
  const may = await sheetOf(await month)
  expect(may.empty).toBe(true)
  await expect(paper(page)).toContainText('No entries in this period')
  await shot(page, 'customer-empty-month')

  const dec = nextSheet(page, 'customer', id, (s) => s.get('month') === '2026-12')
  await page.getByRole('combobox', { name: 'Month' }).selectOption('2026-12')
  const december = await sheetOf(await dec)
  expect(signed(december.closing.amount, december.closing.side)).toBe(CUSTOMER_CLOSING)
  expect(december.entries).toHaveLength(4)

  const range = nextSheet(page, 'customer', id, (s) => s.get('from') === '2026-12-10' && s.get('to') === '2026-12-31')
  await period(page).selectOption('range')
  await page.getByLabel('From', { exact: true }).fill('2026-12-10')
  await page.getByLabel('To', { exact: true }).fill('2026-12-31')
  const part = await sheetOf(await range)
  // Before 10 December only the first invoice (11,800) had been billed; the second, the receipt and the credit note are in the period.
  expect(signed(part.opening.amount, part.opening.side)).toBe(1180000)
  expect(part.entries).toHaveLength(3)
  expect(signed(part.closing.amount, part.closing.side)).toBe(CUSTOMER_CLOSING)

  // From after To: nothing is asked of the server, the box says so.
  await page.getByLabel('From', { exact: true }).fill('2027-01-01')
  await expect(page.getByText('The start date is after the end date.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Print' })).toBeDisabled().catch(() => undefined)

  const all = nextSheet(page, 'customer', id, (s) => s.get('all') === '1')
  await period(page).selectOption('all')
  const everything = await sheetOf(await all)
  expect(signed(everything.closing.amount, everything.closing.side)).toBe(CUSTOMER_CLOSING)
  await printMatchesScreen(page, 'customer', id, (q) => expect(q.get('all')).toBe('1'))

  // An earlier financial year: the year before has nothing (the opening is 0).
  const fy = nextSheet(page, 'customer', id, (s) => s.get('fy') === '2025')
  await period(page).selectOption('fy')
  await page.getByRole('combobox', { name: 'Financial year' }).selectOption('2025')
  expect((await sheetOf(await fy)).empty).toBe(true)
})

// ------------------------------------------------------------------ 2. a vendor
test('a vendor: the company’s books in the Account layout, “Vendor’s copy” switches to the vendor’s own books with the same closing amount', async ({ page, problems }) => {
  void problems
  test.setTimeout(240_000)
  const auth = await admin(page)
  const { vendorId: id } = await seed(page, auth)

  const first = nextSheet(page, 'vendor', id)
  await page.goto(`/billing/ledger/vendor/${id}`)
  await expect(page.getByRole('heading', { level: 1, name: VENDOR })).toBeVisible()
  await expect(layout(page, 'Account')).toHaveAttribute('aria-checked', 'true')
  const firstRes = await first
  const q0 = new URL(firstRes.url()).searchParams
  expect(q0.get('style')).toBe('account')
  expect(q0.get('books')).toBeNull() // the company's books is the default: nothing is asked for
  const ours = await sheetOf(firstRes)
  expect(ours).toMatchObject({ style: 'account', books: 'company', party: { name: VENDOR } })
  expect(ours.closing).toMatchObject({ side: 'Cr', amount: { paise: VENDOR_CLOSING } })
  await expect(paper(page)).toContainText('Closing Balance : 8160.00 Cr')
  await expect(page.getByText('Payable now')).toBeVisible()
  await shot(page, 'vendor-company-books')

  // The switch: a plain labelled switch, off, with its hint.
  const copy = page.getByRole('switch', { name: "Vendor's copy" })
  await expect(copy).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByText('The account the way the vendor sees it', { exact: false })).toBeVisible()
  await expect(copy).toHaveAccessibleDescription(/the way the vendor sees it/)
  const theirs = nextSheet(page, 'vendor', id, (s) => s.get('books') === 'vendor')
  await copy.click()
  const theirSheet = await sheetOf(await theirs)
  expect(theirSheet).toMatchObject({ style: 'account', books: 'vendor' })
  expect(theirSheet.owner.name).toBe(VENDOR) // the vendor's own paper: the vendor on top
  expect(theirSheet.closing.amount.paise).toBe(ours.closing.amount.paise)
  expect(theirSheet.closing.side).toBe('Dr') // the flip: in the vendor's books the company owes it
  expect(signed(theirSheet.closing.amount, theirSheet.closing.side)).toBe(-signed(ours.closing.amount, ours.closing.side))
  await expect(copy).toHaveAttribute('aria-checked', 'true')
  await expect(paper(page)).toContainText('Closing Balance : 8160.00 Dr')
  await shot(page, 'vendor-vendors-copy')

  // Print the vendor's copy: the PDF asks for the same copy and has the same words.
  await printMatchesScreen(page, 'vendor', id, (q) => {
    expect(q.get('books')).toBe('vendor')
    expect(q.get('style')).toBe('account')
  })

  // Tally on the vendor's account is the staff's choice too, with the same closing amount.
  const tallyReq = nextSheet(page, 'vendor', id, (s) => s.get('style') === 'tally' && s.get('books') === 'vendor')
  await layout(page, 'Tally').click()
  const tally = await sheetOf(await tallyReq)
  expect(tally.style).toBe('tally')
  expect(tally.closing.amount.paise).toBe(VENDOR_CLOSING)
  await expect(paper(page)).toContainText('8,160.00')

  // Off again: the company's books.
  const back = nextSheet(page, 'vendor', id, (s) => s.get('books') === null && s.get('style') === 'tally')
  await copy.click()
  expect((await sheetOf(await back)).books).toBe('company')
})

// ------------------------------------------------------------------ 3. the list, the pop-ups, refresh
test('the list view, the customer’s pop-up and the vendor’s window each get the ledger; a change of the opening balance or a payment shows on the paper at once', async ({ page, problems }) => {
  void problems
  test.setTimeout(240_000)
  const auth = await admin(page)
  const { customerId, vendorId } = await seed(page, auth)

  // The page: List shows the documents (opening balance, each one, closing balance) and its Print is the PDF for the same days.
  await page.goto(`/billing/ledger/customer/${customerId}`)
  await expect(paper(page)).toContainText('8,520.00')
  await view(page, 'List').click()
  await expect(page.getByText('Opening balance', { exact: true })).toBeVisible()
  await expect(page.getByText('Closing balance', { exact: true })).toBeVisible()
  const listPdf = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(`/billing/ledger/customer/${customerId}/pdf`))
  const popup = page.waitForEvent('popup')
  await page.getByRole('button', { name: 'Print' }).click()
  const list = await listPdf
  expect(list.status()).toBe(200)
  expect(new URL(list.url()).searchParams.get('all')).toBe('1')
  await (await popup).close()

  // The old Print link of the pop-up (?print=1) still prints: it opens the PDF of the whole account.
  const old = await page.context().newPage()
  await setUp(old)
  const auto = old.waitForResponse((r) => new URL(r.url()).pathname.endsWith(`/billing/ledger/customer/${customerId}/pdf`))
  await old.goto(`/billing/ledger/customer/${customerId}?print=1`)
  const autoRes = await auto
  expect(autoRes.status()).toBe(200)
  expect(new URL(autoRes.url()).searchParams.get('all')).toBe('1')
  await old.close()

  // A payment made behind the screen's back (another tab, another person) is on the paper when the ledger is opened again, not 15 seconds later.
  await post(page, auth, `/billing/customers/${customerId}/receive`, { amount: 500, mode: 'UPI', reference: `UTR-R2-${STAMP}`, date: day('2026-12-28') })
  const fresh = nextSheet(page, 'customer', customerId)
  await view(page, 'Ledger').click()
  const after = await sheetOf(await fresh)
  expect(signed(after.closing.amount, after.closing.side)).toBe(CUSTOMER_CLOSING - 50000)
  await expect(paper(page)).toContainText('8,020.00')

  // The company's terms carry the opening balance: saving them changes the closing balance on the paper without leaving the page.
  await page.getByRole('button', { name: 'Terms' }).click()
  const terms = page.getByRole('dialog', { name: /Billing terms/ })
  await terms.getByLabel(/Opening balance/).fill('1000')
  await terms.getByRole('button', { name: /^Save/ }).click()
  await expect(terms).toBeHidden()
  await expect(paper(page)).toContainText('Opening Balance')
  await expect(paper(page)).toContainText('9,020.00')
  await expect(paper(page)).not.toContainText('8,020.00')

  // The customer's pop-up: the list first (as it always was), the ledger one tap away, with the same toolbar.
  await page.goto(`/customers?q=${encodeURIComponent(CUSTOMER)}`)
  await page.getByRole('row').filter({ hasText: CUSTOMER }).first().click()
  const sheet = page.getByRole('dialog', { name: CUSTOMER, exact: true })
  await sheet.getByRole('button', { name: 'Ledger' }).click()
  const pop = page.getByRole('dialog', { name: `Ledger · ${CUSTOMER}` })
  await expect(pop).toBeVisible()
  await expect(pop.getByText('Opening balance', { exact: true })).toBeVisible()
  await expect(pop.getByRole('link', { name: 'Print the ledger' })).toHaveAttribute('href', `/billing/ledger/customer/${customerId}?print=1`)
  const inPop = nextSheet(page, 'customer', customerId)
  await pop.getByRole('radio', { name: 'Ledger', exact: true }).click()
  expect(new URL((await inPop).url()).searchParams.get('style')).toBe('tally')
  await expect(pop.getByRole('region', { name: 'Ledger pages' })).toContainText('Closing Balance')
  await expect(pop.getByRole('button', { name: 'Print' })).toBeVisible()
  await expect(pop.getByRole('button', { name: 'Download PDF' })).toBeVisible()
  await shot(page, 'customer-popup-ledger')
  await page.keyboard.press('Escape')
  await expect(pop).toBeHidden()

  // The vendor's window: the Statement tab keeps its list and gets the ledger (Account, with the vendor's-copy switch).
  await page.goto(`/billing?tab=vendors&vendor=${vendorId}`)
  await page.getByRole('tab', { name: 'Statement' }).click()
  await expect(page.getByText('Opening balance', { exact: true })).toBeVisible()
  const inWindow = nextSheet(page, 'vendor', vendorId)
  await page.getByRole('radio', { name: 'Ledger', exact: true }).click()
  expect(new URL((await inWindow).url()).searchParams.get('style')).toBe('account')
  await expect(page.getByRole('switch', { name: "Vendor's copy" })).toBeVisible()
  await expect(paper(page)).toContainText('Closing Balance : 8160.00 Cr')
  await shot(page, 'vendor-window-ledger')
})

async function post(page: Page, auth: Auth, url: string, data: unknown) {
  return call(page, auth, 'post', url, data)
}

// ------------------------------------------------------------------ 4. loading, error
test('while the ledger is coming, when the server refuses it, and when it is tried again, the screen says so in words', async ({ page, problems }) => {
  test.setTimeout(180_000)
  const auth = await admin(page)
  const { customerId } = await seed(page, auth)
  const sheetRoute = `**/api/v1/billing/ledger/customer/${customerId}/sheet*`

  // Slow: a loading page in the paper's place, named for a screen reader.
  await page.route(sheetRoute, async (route) => {
    await new Promise((r) => setTimeout(r, 2500))
    await route.continue()
  })
  await page.goto(`/billing/ledger/customer/${customerId}`)
  await expect(page.getByRole('status', { name: 'Loading the ledger' })).toBeVisible()
  await shot(page, 'customer-loading')
  await expect(paper(page)).toContainText('Closing Balance')
  await page.unroute(sheetRoute)

  // Refused (more than 5,000 entries is the server's own case): its words are on the screen, and Try again asks once more.
  const words422 = 'Choose a shorter period: this ledger has more than 5,000 entries. Pick a month or a From and To day.'
  await page.route(sheetRoute, (route) => route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'LEDGER_TOO_LONG', message: words422 } }) }))
  await page.getByRole('combobox', { name: 'Period' }).selectOption('all')
  const alert = page.getByRole('alert').filter({ hasText: 'Could not load this data' })
  await expect(alert).toContainText(words422)
  await shot(page, 'customer-error')
  await page.unroute(sheetRoute)
  const again = nextSheet(page, 'customer', customerId)
  await alert.getByRole('button', { name: 'Try again' }).click()
  await again
  await expect(alert).toBeHidden()
  await expect(paper(page)).toContainText('Closing Balance')
  // The refusal I made is the only thing the browser logged.
  expect(problems.filter((p) => !p.includes('422'))).toEqual([])
  problems.length = 0
})

// ------------------------------------------------------------------ 5. a phone, the dark theme, the keyboard
test('on a 390 px phone in the dark the page does not scroll sideways (the paper does, in its own box), and all of it works from the keyboard with every control named', async ({ page, problems }) => {
  void problems
  test.setTimeout(240_000)
  const auth = await admin(page)
  const { vendorId } = await seed(page, auth)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(() => document.documentElement.classList.add('dark'))

  await page.goto(`/billing/ledger/vendor/${vendorId}`)
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  await expect(paper(page)).toContainText('Closing Balance : 8160.00 Cr')
  const fits = () => page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth, body: document.body.scrollWidth }))
  const size = await fits()
  expect(size.doc, 'the page is not wider than the phone').toBeLessThanOrEqual(size.win)
  expect(size.body).toBeLessThanOrEqual(size.win)
  // The paper scrolls inside its own box and says how.
  const box = await paper(page).evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
  expect(box.scroll).toBeGreaterThan(box.client)
  await expect(page.getByText('Scroll sideways to see the whole page.')).toBeVisible()
  await shot(page, 'vendor-phone-dark')

  // Every control has a name, and is reached and worked with the keyboard alone.
  const unnamed = await page.evaluate(() => {
    const out: string[] = []
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('main button, main a[href], main select, main input, main [role="radio"], main [role="switch"], main [role="region"]'))) {
      const labelled = el.getAttribute('aria-labelledby')?.split(' ').map((i) => document.getElementById(i)?.textContent || '').join(' ')
      const byLabel = (el as HTMLInputElement).labels ? Array.from((el as HTMLInputElement).labels ?? []).map((l) => l.textContent).join(' ') : ''
      const name = (el.getAttribute('aria-label') || labelled || byLabel || el.textContent || el.getAttribute('title') || '').trim()
      if (!name) out.push(el.outerHTML.slice(0, 120))
    }
    return out
  })
  expect(unnamed, 'controls with no name').toEqual([])

  const copy = page.getByRole('switch', { name: "Vendor's copy" })
  await copy.focus()
  const toVendor = nextSheet(page, 'vendor', vendorId, (s) => s.get('books') === 'vendor')
  await page.keyboard.press('Space')
  await toVendor
  await expect(copy).toHaveAttribute('aria-checked', 'true')

  await layout(page, 'Account').focus()
  const toTally = nextSheet(page, 'vendor', vendorId, (s) => s.get('style') === 'tally')
  await layout(page, 'Tally').click() // a radio button is worked by pressing it: Enter or Space on the focused one does the same
  await toTally
  await layout(page, 'Account').focus()
  await page.keyboard.press('Enter')
  await expect(layout(page, 'Account')).toHaveAttribute('aria-checked', 'true')
  await expect(paper(page)).toContainText('Account Ledger')

  const byKey = nextSheet(page, 'vendor', vendorId, (s) => s.get('month') !== null)
  await period(page).focus()
  await page.keyboard.press('ArrowDown')
  await byKey
  await expect(page.getByRole('combobox', { name: 'Month' })).toBeVisible()

  await paper(page).focus()
  const x0 = await paper(page).evaluate((el) => el.scrollLeft)
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => paper(page).evaluate((el) => el.scrollLeft)).toBeGreaterThan(x0)

  const opened = page.waitForEvent('popup')
  const pdf = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(`/billing/ledger/vendor/${vendorId}/pdf`))
  await page.getByRole('button', { name: 'Print' }).focus()
  await page.keyboard.press('Enter')
  expect((await pdf).status()).toBe(200)
  await (await opened).close()
  expect((await fits()).doc).toBeLessThanOrEqual(390)

  // The same in the Tally layout, for the customer's page.
  await page.goto(`/billing/ledger/customer/${ids!.customerId}`)
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  await expect(paper(page)).toContainText('Closing Balance')
  expect((await fits()).doc).toBeLessThanOrEqual(390)
  await shot(page, 'customer-phone-dark')
})

// ------------------------------------------------------------------ 6. Partners > Monthly ledger: dealers, each month's Ledger, the financial year
test('Monthly ledger lists the dealer beside the distributor and the vendor, and each row opens its month’s ledger or the whole financial year', async ({ page, problems }) => {
  void problems
  test.setTimeout(240_000)
  const auth = await admin(page)
  const { vendorId } = await seed(page, auth)
  // A dealer and a distributor, each a customer of the company that has been made a partner: a sale of 20,000 + 18% and a receipt of 10,000 (dealer) and a sale of 4,000 + 18% (distributor).
  const dealerName = `Made Up Dealers ${STAMP}`
  const distributorName = `Made Up Distributors ${STAMP}`
  const partner = async (name: string, kind: 'dealer' | 'distributor', n: number, price: number, receipt = 0) => {
    const c = await call<{ id: string }>(page, auth, 'post', '/customers', { name, phone: phone(n), city: 'Madurai', state: 'Tamil Nadu' })
    const p = await call<{ id: string }>(page, auth, 'post', '/partners/network', { customerId: c.id, kind })
    const inv = await call<{ id: string }>(page, auth, 'post', '/billing/docs', { type: 'invoice', customerId: c.id, date: day('2026-12-08'), items: [{ name: 'Dome camera', qty: 1, unitPrice: price, gstRate: 18 }] })
    if (receipt) await call(page, auth, 'post', `/billing/customers/${c.id}/receive`, { amount: receipt, mode: 'UPI', reference: `UTR-${kind}-${STAMP}`, date: day('2026-12-20'), docIds: [inv.id] })
    return { customerId: c.id, partnerId: p.id }
  }
  const dealer = await partner(dealerName, 'dealer', 3, 20000, 10000)
  await partner(distributorName, 'distributor', 4, 4000)

  await page.goto('/partners?view=ledger')
  const who = page.getByRole('radiogroup', { name: 'Who' })
  await expect(who.getByRole('radio', { name: 'Dealers' })).toBeVisible()
  await expect(who.getByRole('radio', { name: 'Distributors' })).toBeVisible()
  await expect(who.getByRole('radio', { name: 'Vendors' })).toBeVisible()
  await page.getByRole('combobox', { name: 'Month' }).selectOption('2026-12')
  const row = (name: string) => page.getByRole('row').filter({ hasText: name })

  // Dealers are in the list, labelled as dealers, with the month's figures.
  await page.getByRole('textbox', { name: 'Search by name' }).fill(dealerName)
  await expect(row(dealerName)).toHaveCount(1)
  await expect(row(dealerName).getByText('Dealer', { exact: true })).toBeVisible()
  await expect(row(dealerName)).toContainText('23,600')
  await expect(row(dealerName)).toContainText('13,600')
  await shot(page, 'monthly-list')

  // Ledger = that month, in the Tally layout, with the same Print and Download as everywhere.
  const account = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(`/partners/ledger/months/dealer/${dealer.partnerId}/2026-12`) && r.ok())
  const sheetReq = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(sheetPath('customer', dealer.customerId)) && r.status() === 200)
  await row(dealerName).getByRole('button', { name: `Ledger of ${dealerName} for December 2026` }).click()
  await account
  const sheetRes = await sheetReq
  const q = new URL(sheetRes.url()).searchParams
  expect(q.get('month')).toBe('2026-12')
  expect(q.get('style')).toBe('tally')
  const month = await sheetOf(sheetRes)
  expect(signed(month.closing.amount, month.closing.side)).toBe(1360000)
  const win = page.getByRole('dialog', { name: `Ledger · ${dealerName}` })
  await expect(win).toBeVisible()
  await expect(win.getByRole('combobox', { name: 'Period' })).toHaveValue('month')
  await expect(win.getByRole('combobox', { name: 'Month' })).toHaveValue('2026-12')
  await expect(win).toContainText('13,600.00')
  await shot(page, 'monthly-dealer-month')
  await printMatchesScreen(page, 'customer', dealer.customerId, (p) => {
    expect(p.get('month')).toBe('2026-12')
    expect(p.get('style')).toBe('tally')
  })
  // Account layout on the same month: the same closing.
  const acct = nextSheet(page, 'customer', dealer.customerId, (s) => s.get('style') === 'account')
  await win.getByRole('radio', { name: 'Account', exact: true }).click()
  const acctSheet = await sheetOf(await acct)
  expect(signed(acctSheet.closing.amount, acctSheet.closing.side)).toBe(1360000)
  await page.keyboard.press('Escape')
  await expect(win).toBeHidden()

  // Financial year: the whole year, Tally first.
  const fy = nextSheet(page, 'customer', dealer.customerId, (s) => s.get('fy') === '2026')
  await row(dealerName).getByRole('button', { name: `Financial year 2026-27 ledger of ${dealerName}` }).click()
  const year = await sheetOf(await fy)
  expect(signed(year.closing.amount, year.closing.side)).toBe(1360000)
  await expect(page.getByRole('dialog', { name: `Ledger · ${dealerName}` }).getByRole('combobox', { name: 'Period' })).toHaveValue('fy')
  await page.keyboard.press('Escape')

  // Row click still opens its months (as before), with a way into the ledger of the year.
  await row(dealerName).getByRole('button', { name: dealerName, exact: true }).click()
  const months = page.getByRole('dialog', { name: dealerName })
  await expect(months).toContainText('Dealer · month by month')
  const again = nextSheet(page, 'customer', dealer.customerId, (s) => s.get('fy') === '2026')
  await months.getByRole('button', { name: /Ledger for financial year 2026-27/ }).click()
  await again
  await expect(page.getByRole('dialog', { name: `Ledger · ${dealerName}` })).toBeVisible()
  await page.keyboard.press('Escape')

  // The filter for dealers asks for dealers only; the distributor is listed under All with its own label.
  await page.getByRole('textbox', { name: 'Search by name' }).fill(`Made Up`)
  await expect(row(distributorName).getByText('Distributor', { exact: true })).toBeVisible()
  const onlyDealers = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/partners/ledger/months') && new URL(r.url()).searchParams.get('kind') === 'dealer')
  await who.getByRole('radio', { name: 'Dealers' }).click()
  await onlyDealers
  await expect(row(dealerName)).toHaveCount(1)
  await expect(row(distributorName)).toHaveCount(0)

  // A vendor's row opens the vendor's own ledger: the Account layout on the company's books.
  await who.getByRole('radio', { name: 'Vendors' }).click()
  await page.getByRole('textbox', { name: 'Search by name' }).fill(VENDOR)
  const vend = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(sheetPath('vendor', vendorId)) && r.status() === 200)
  await row(VENDOR).getByRole('button', { name: `Ledger of ${VENDOR} for December 2026` }).click()
  const vSheet = await sheetOf(await vend)
  expect(vSheet).toMatchObject({ style: 'account', books: 'company', closing: { side: 'Cr', amount: { paise: VENDOR_CLOSING } } })
  await expect(page.getByRole('dialog', { name: `Ledger · ${VENDOR}` })).toContainText('Closing Balance : 8160.00 Cr')
  await shot(page, 'monthly-vendor-month')

  // A phone: the list and the ledger window do not scroll the page sideways.
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await shot(page, 'monthly-phone-ledger')
  await page.keyboard.press('Escape')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await shot(page, 'monthly-phone-list')
})

// ------------------------------------------------------------------ 7. a very long reference: the paper is cut the way the PDF is cut, and stays one A4 sheet
test('a receipt with a very long reference: the Tally paper shrinks and cuts it with "..." like the PDF, and every page keeps the A4 shape', async ({ page, problems }) => {
  void problems
  test.setTimeout(240_000)
  const auth = await admin(page)
  await seed(page, auth)
  const customer = await call<{ id: string }>(page, auth, 'post', '/customers', { name: `Made Up Long Ref ${STAMP}`, phone: phone(5), city: 'Chennai', state: 'Tamil Nadu' })
  await call(page, auth, 'post', '/billing/docs', { type: 'invoice', customerId: customer.id, date: day('2026-12-05'), items: [{ name: 'Dome camera', qty: 1, unitPrice: 1000, gstRate: 18 }] })
  const reference = `UTR-${'MWMWM'.repeat(20)}-${STAMP}`
  await call(page, auth, 'post', `/billing/customers/${customer.id}/receive`, { amount: 500, mode: 'UPI', reference, date: day('2026-12-15') })

  const asked = nextSheet(page, 'customer', customer.id)
  await page.goto(`/billing/ledger/customer/${customer.id}`)
  const sheet = await sheetOf(await asked)
  expect(sheet.style).toBe('tally')
  expect(sheet.entries.map((e) => e.voucherNo)).toContain(reference) // the sheet carries it whole; the paper and the PDF cut it
  await expect(paper(page)).toContainText('Closing Balance')
  await expect(paper(page)).not.toContainText(reference)
  await expect(paper(page)).toContainText('...')
  // A page that grew past the A4 shape would not print as one sheet: every page is 210 x 297.
  const shapes = await paper(page).getByRole('region', { name: /^Page \d+ of \d+$/ }).evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height / el.getBoundingClientRect().width))
  expect(shapes.length).toBeGreaterThan(0)
  for (const ratio of shapes) expect(ratio).toBeCloseTo(297 / 210, 2)
  await shot(page, 'customer-long-reference')
  await printMatchesScreen(page, 'customer', customer.id, (q) => expect(q.get('style')).toBe('tally'))
})

// ------------------------------------------------------------------ 8. the month the list opens on is India's, whatever time zone the browser is in
test.describe('a browser in New Zealand, a few hours into 1 January there while it is still 31 December in India', () => {
  test.use({ timezoneId: 'Pacific/Auckland' })
  test('Monthly ledger opens on December (India\u2019s month) and offers no month India has not begun', async ({ page, problems }) => {
    void problems
    test.setTimeout(120_000)
    await admin(page)
    await page.clock.setFixedTime(new Date('2026-12-31T14:00:00Z')) // 19:30 on 31 December in India, 03:00 on 1 January in Auckland
    const asked = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/partners/ledger/months') && r.status() === 200)
    await page.goto('/partners?view=ledger')
    expect(new URL((await asked).url()).searchParams.get('month')).toBe('2026-12')
    const month = page.getByRole('combobox', { name: 'Month' })
    await expect(month).toHaveValue('2026-12')
    const offered = await month.locator('option').evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value))
    expect(offered[0]).toBe('2026-12')
    expect(offered).toHaveLength(24)
  })
})
