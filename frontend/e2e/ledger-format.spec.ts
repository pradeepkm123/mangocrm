import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Browser, Locator, Page, Response } from '@playwright/test'
import { test, expect, signIn } from './fixtures'
import { measureContrast } from './contrast-measure'

/**
 * The partner portal's ledger screens (design A.1-4, A.3-3, A.4): a vendor's Ledger in the Account layout, a distributor's and a dealer's in the Tally layout
 * (their account with the company, and a dealer's with its distributor), each for a financial year, a month, From / To or all time. Print opens the
 * PDF, whose text is the screen's paper; Download saves it; every month of "Month by month" has a Ledger and a Financial year. The Money tab and the
 * menu say "Ledger"; an account whose link has ended is not offered (its old statement is only reached from what is still owed).
 * It runs on the seeded demo (the demo vendor, distributor and dealer: made-up people) and signs in seven times (well under 30 in 15 minutes).
 * UI_SHOTS = a folder to keep screenshots of the states.
 */
// (the tests run in this order, one worker: the last one moves the demo dealer away from its distributor, so it stays last; it puts the dealer back on its
// old terms when it is over, because the specs that run after this one on the same server, partner-invoice among them, sell from that distributor to that dealer)
const SHOTS = process.env.UI_SHOTS

type Auth = { headers: { authorization: string } }
type Money = { paise: number; text: string }
type Sheet = {
  style: 'tally' | 'account'
  books: 'seller' | 'vendor' | 'company'
  title: string
  owner: { name: string }
  party: { name: string }
  period: { from: string | null; to: string; label: string }
  opening: { amount: Money; side: 'Dr' | 'Cr' | null; text: string }
  entries: { id: string; voucherNo: string; debit: Money | null; credit: Money | null; link: unknown }[]
  closing: { amount: Money; side: 'Dr' | 'Cr' | null; text: string }
  twoSided: null | { closingRow: { word: 'To' | 'By'; amount: Money } | null; grand: Money }
  empty: boolean
}

// ------------------------------------------------------------------ helpers
const words = (s: string) => s.replace(/[\s\u00a0]+/g, ' ').trim()
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` })
}
/** The financial year (its first year) today falls in, as the screen works it out. */
const thisFy = () => {
  const t = new Date()
  return t.getMonth() + 1 >= 4 ? t.getFullYear() : t.getFullYear() - 1
}
const thisMonth = () => {
  const t = new Date()
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`
}
const signed = (m: { paise: number }, side: 'Dr' | 'Cr' | null) => (side === 'Cr' ? -m.paise : m.paise)

/** Every page load waits for the web fonts from Google: a slow road to them is not what this spec is about; the month-end backup dialog is put off. */
async function prepare(page: Page) {
  await page.addInitScript(() => {
    try {
      sessionStorage.setItem('backup:later', '1')
    } catch {
      /* private mode */
    }
  })
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
}

/** Signs in and returns the header that the API calls of this test carry. */
async function signedIn(page: Page, email: string): Promise<Auth> {
  await prepare(page)
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 60_000 })
  await signIn(page, email)
  return { headers: { authorization: (await authed).headers().authorization } }
}
async function anotherLogin(browser: Browser, email: string) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const page = await ctx.newPage()
  const auth = await signedIn(page, email)
  return { ctx, page, auth }
}

async function call<T>(page: Page, auth: Auth, method: 'get' | 'post', url: string, data?: unknown): Promise<T> {
  const r = await page.request[method](`/api/v1${url}`, { ...auth, ...(data === undefined ? {} : { data }) })
  if (!r.ok()) throw new Error(`${method.toUpperCase()} ${url} -> ${r.status()} ${(await r.text()).slice(0, 300)}`)
  return (await r.json()).data as T
}

/** The next sheet the page asks for on this route (`want` narrows it to one period or account). */
const nextSheet = (page: Page, base: string, want: (q: URLSearchParams) => boolean = () => true) =>
  page.waitForResponse((r) => {
    const u = new URL(r.url())
    return u.pathname.endsWith(`${base}/sheet`) && want(u.searchParams) && r.status() === 200
  })
const sheetOf = async (r: Response) => (await r.json()).data as Sheet
const paper = (from: Page | Locator) => from.getByRole('region', { name: 'Ledger pages' })
const period = (from: Page | Locator) => from.getByRole('combobox', { name: 'Period', exact: true })

/** What a person sees on the paper: the table's caption and the hidden column names are read aloud but not drawn, so they are left out. */
const paperText = async (region: Locator) =>
  words(
    await region.evaluate((el) => {
      const c = el.cloneNode(true) as HTMLElement
      c.querySelectorAll('caption, .sr-only').forEach((x) => x.remove())
      document.body.append(c)
      const t = c.innerText
      c.remove()
      return t
    }),
  )

/** The paper shows what the server's sheet says: both names, the period, every voucher number and amount, the closing balance, or the empty line. */
async function expectPaper(region: Locator, sheet: Sheet) {
  const text = await paperText(region)
  const low = text.toLowerCase()
  expect(low, 'the owner of the books is on the paper').toContain(words(sheet.owner.name).toLowerCase())
  expect(low, 'the account holder is on the paper').toContain(words(sheet.party.name).toLowerCase())
  if (sheet.empty) {
    expect(text).toContain('No entries in this period')
    return
  }
  for (const e of sheet.entries) {
    // (a long bank reference wraps over two lines on the paper)
    if (e.voucherNo) expect(text.replace(/\s/g, ''), `voucher ${e.voucherNo}`).toContain(e.voucherNo.replace(/\s/g, ''))
    for (const m of [e.debit, e.credit]) if (m) expect(text, `amount ${m.text}`).toContain(m.text)
  }
  if (sheet.style === 'account') {
    expect(text).toContain(sheet.title)
    expect(text).toContain(words(sheet.closing.text))
    expect(text).toContain(words(sheet.period.label))
  } else {
    expect(text).toContain('Ledger Account')
    if (sheet.twoSided?.closingRow) expect(text).toContain(sheet.twoSided.closingRow.amount.text)
    if (sheet.twoSided) expect(text).toContain(sheet.twoSided.grand.text)
  }
}

/** A portal sheet carries no id of a company record and no link (design E.1). */
function expectPortalSheet(sheet: Sheet) {
  for (const e of sheet.entries) {
    expect(e.id, 'an entry id is a counter, never a record id').toMatch(/^r\d+$/)
    expect(e.link).toBeNull()
  }
  expect(JSON.stringify(sheet)).not.toMatch(/[0-9a-f]{24}/)
}

/** The pages of a PDF as the text strings drawn on them (the backend's PDF reader, the one the layout tests use). */
async function pdfStrings(body: Buffer): Promise<string[]> {
  const mod = (await import(pathToFileURL(path.resolve(import.meta.dirname, '../../backend/tests/pdf-read.js')).href)) as {
    readPdf: (b: Buffer) => { pages: { texts: { s: string }[] }[] }
  }
  return mod.readPdf(body).pages.flatMap((p) => p.texts.map((t) => words(t.s)).filter(Boolean))
}

/**
 * Print opens the PDF: the request is the ledger's PDF route with the same days (and account) as the screen, the answer is a PDF, and every word of it
 * is on the screen's paper and every word of the paper is in the PDF (the page captions aside).
 */
async function printMatchesScreen(page: Page, scope: Page | Locator, pdfRoute: string, asks: (q: URLSearchParams) => void) {
  const screen = await paperText(paper(scope))
  const asked = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(pdfRoute))
  const opened = page.waitForEvent('popup')
  await scope.getByRole('button', { name: 'Print' }).click()
  const res = await asked
  const popup = await opened
  const q = new URL(res.url()).searchParams
  asks(q)
  expect(q.get('download'), 'Print is the PDF to read, not a download').toBeNull()
  expect(q.get('style'), 'a portal ledger has one fixed layout').toBeNull()
  expect(res.status()).toBe(200)
  expect(res.headers()['content-type']).toContain('application/pdf')
  expect(res.headers()['content-disposition']).toMatch(/^inline; filename="[A-Za-z0-9_-]+\.pdf"$/)
  expect(res.headers()['cache-control']).toContain('no-store')
  const pdf = (await pdfStrings(await res.body())).join(' ')
  sameText(screen, pdf)
  await popup.close()
}

/** "Page 2 of 3" is the page's own caption, not the ledger's text. */
const noCaptions = (s: string) => s.replace(/\bPage \d+( of \d+)?\b/g, ' ')
/** A paper may wrap a long reference over two lines where the PDF keeps it whole, so text is compared without its spaces as well. */
const squash = (s: string) => noCaptions(s).replace(/\s+/g, '')
/** Every word of each side is somewhere in the other, and both are made of the same characters: nothing missing and nothing extra. */
function sameText(screen: string, pdf: string) {
  const wordsOf = (s: string) => noCaptions(s).split(' ').filter(Boolean)
  expect(
    wordsOf(pdf).filter((w) => !squash(screen).includes(w)),
    'words of the PDF that the screen does not show',
  ).toEqual([])
  expect(
    wordsOf(screen).filter((w) => !squash(pdf).includes(w)),
    'words of the screen that the PDF does not have',
  ).toEqual([])
  const count = (s: string) => {
    const n: Record<string, number> = {}
    for (const c of squash(s)) n[c] = (n[c] || 0) + 1
    return n
  }
  const a = count(screen)
  const b = count(pdf)
  const differ: Record<string, string> = {}
  for (const c of new Set([...Object.keys(a), ...Object.keys(b)])) if ((a[c] || 0) !== (b[c] || 0)) differ[c] = `screen ${a[c] || 0}, PDF ${b[c] || 0}`
  expect(differ, 'characters that are on one side more often than on the other').toEqual({})
}

/** Download saves the same PDF under the server's name. */
async function downloadSaves(page: Page, scope: Page | Locator, pdfRoute: string) {
  const download = page.waitForEvent('download')
  const asked = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(pdfRoute) && new URL(r.url()).searchParams.get('download') === '1')
  await scope.getByRole('button', { name: 'Download PDF' }).click()
  const res = await asked
  expect(res.status()).toBe(200)
  expect(res.headers()['content-disposition']).toMatch(/^attachment; filename="[A-Za-z0-9_-]+\.pdf"$/)
  expect((await download).suggestedFilename()).toMatch(/^[A-Za-z0-9_-]+\.pdf$/)
}

/**
 * Every way of picking the days, on the page that is open: All time, a month (this one and the oldest on offer), From / To (a stretch long before the
 * account began), another financial year; each asks the route for those days and draws what comes back. `oldClosing` is what the older statement route
 * says the account stands at, all time: the ledger's closing balance must be the same number.
 */
async function everyPeriod(page: Page, auth: Auth, base: string, query: string, oldClosing: () => Promise<number>) {
  // All time: the whole account, whose closing balance is the older statement's.
  let asked = nextSheet(page, base, (q) => q.get('all') === '1')
  await period(page).selectOption({ label: 'All time' })
  let sheet = await sheetOf(await asked)
  expectPortalSheet(sheet)
  expect(sheet.period.from, 'all time has no first day').toBeNull()
  expect(signed(sheet.closing.amount, sheet.closing.side), 'the closing balance is the statement’s').toBe(await oldClosing())
  expect(sheet.entries.length, 'the demo account has entries').toBeGreaterThan(0)
  await expectPaper(paper(page), sheet)

  // This month.
  asked = nextSheet(page, base, (q) => q.get('month') === thisMonth())
  await period(page).selectOption({ label: 'A month' })
  await expect(page.getByLabel('Month', { exact: true })).toBeVisible()
  sheet = await sheetOf(await asked)
  await expectPaper(paper(page), sheet)

  // The oldest month on offer (36 months back): its opening is what the account stood at before it, or the empty line.
  const months = page.getByLabel('Month', { exact: true })
  const oldest = await months.locator('option').last().getAttribute('value')
  expect(oldest).toMatch(/^\d{4}-\d{2}$/)
  asked = nextSheet(page, base, (q) => q.get('month') === oldest)
  await months.selectOption(oldest!)
  sheet = await sheetOf(await asked)
  await expectPaper(paper(page), sheet)

  // From - To, long before the account began. (Changing the kind of period keeps the days on screen, and a sheet the page already has is not asked for again.)
  await period(page).selectOption({ label: 'From – To' })
  await expect(page.getByLabel('From', { exact: true })).toBeVisible()
  asked = nextSheet(page, base, (q) => q.get('from') === '2020-01-01' && q.get('to') === '2020-01-31')
  await page.getByLabel('From', { exact: true }).fill('2020-01-01')
  await page.getByLabel('To', { exact: true }).fill('2020-01-31')
  sheet = await sheetOf(await asked)
  await expectPaper(paper(page), sheet)

  // The financial year before this one.
  await period(page).selectOption({ label: 'Financial year' })
  await expect(page.getByLabel('Financial year', { exact: true })).toBeVisible()
  asked = nextSheet(page, base, (q) => q.get('fy') === String(thisFy() - 1))
  await page.getByLabel('Financial year', { exact: true }).selectOption(String(thisFy() - 1))
  sheet = await sheetOf(await asked)
  await expectPaper(paper(page), sheet)

  // And back to this year: the page has that sheet already, so what it draws is compared with the server's.
  await page.getByLabel('Financial year', { exact: true }).selectOption(String(thisFy()))
  const back = await call<Sheet>(page, auth, 'get', `${base}/sheet?fy=${thisFy()}${query}`)
  await expect.poll(async () => (await paperText(paper(page))).includes(words(back.period.label))).toBe(true)
  return back
}

/**
 * "Month by month": the Ledger of a month and the Financial year of it each open the paper in a window; Print there is the PDF of those very days,
 * with the words of the paper in the window.
 */
async function monthsOpenTheLedger(page: Page, auth: Auth, base: string, withId?: string) {
  const months = page.getByRole('region', { name: /month by month/i })
  await expect(months.getByRole('button', { name: /^Ledger for / }).first()).toBeVisible()
  // Whatever a first row says, its Ledger names its month: the month it asks for is that of the row.
  const first = months.getByRole('button', { name: /^Ledger for [A-Z]/ }).first()
  const label = ((await first.getAttribute('aria-label')) || '').replace(/^Ledger for /, '')
  const asked = nextSheet(page, base, (q) => /^\d{4}-\d{2}$/.test(q.get('month') || '') && (!withId || q.get('with') === withId))
  await first.click()
  const dialog = page.getByRole('dialog', { name: `Ledger · ${label}` })
  await expect(dialog).toBeVisible()
  const sheet = await sheetOf(await asked)
  expectPortalSheet(sheet)
  await expectPaper(paper(dialog), sheet)
  await shot(page, `${base.replace(/\W+/g, '-')}-month-window`)
  await printMatchesScreen(page, dialog, `${base}/pdf`, (q) => {
    expect(q.get('month')).toMatch(/^\d{4}-\d{2}$/)
    if (withId) expect(q.get('with')).toBe(withId)
  })
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  // The whole financial year that month is in. The page may hold that year already (the paper behind the window asked for it a moment ago), so the
  // window is compared with what the server says for the year it names, not with a request that may never be made.
  const year = months.getByRole('button', { name: /^Ledger for the financial year of / }).first()
  await year.click()
  const dialog2 = page.getByRole('dialog', { name: /^Ledger · Financial year \d{4}-\d{2}$/ })
  await expect(dialog2).toBeVisible()
  const fy = /Financial year (\d{4})-\d{2}/.exec((await dialog2.getByRole('heading').first().innerText()) || '')?.[1]
  expect(fy, 'the window names the year').toBeTruthy()
  const wholeYear = await call<Sheet>(page, auth, 'get', `${base}/sheet?fy=${fy}${withId ? `&with=${withId}` : ''}`)
  expectPortalSheet(wholeYear)
  await expect.poll(async () => (await paperText(paper(dialog2))).includes(words(wholeYear.period.label))).toBe(true)
  await expectPaper(paper(dialog2), wholeYear)
  await page.keyboard.press('Escape')
  await expect(dialog2).toBeHidden()
}

// ------------------------------------------------------------------ 1. the vendor
test('the vendor: the menu says Ledger, the Account Ledger opens for every period, Print is the PDF, Download saves it, and the months have a Ledger each', async ({ page, problems }) => {
  test.setTimeout(300_000)
  const auth = await signedIn(page, 'vendor@demo.local')
  await page.goto('/portal')
  const menu = page.getByRole('navigation').getByRole('link', { name: 'Ledger', exact: true }).first()
  await expect(menu, 'the menu says Ledger').toBeVisible()
  await expect(page.getByRole('link', { name: 'Statement', exact: true })).toHaveCount(0)

  const first = nextSheet(page, '/portal/vendor/statement')
  await menu.click()
  await expect(page).toHaveURL(/\/portal\/statement$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Ledger' })).toBeVisible()
  const firstRes = await first
  const q0 = new URL(firstRes.url()).searchParams
  expect(q0.get('fy'), 'this financial year first').toBe(String(thisFy()))
  expect(q0.get('style') ?? q0.get('books'), 'the layout is the server’s own').toBeNull()
  const sheet = await sheetOf(firstRes)
  expect(sheet).toMatchObject({ style: 'account', books: 'vendor', title: 'Account Ledger' })
  expectPortalSheet(sheet)
  await expectPaper(paper(page), sheet)
  // The layout of picture 90: the boxed account ledger, with the opening and closing lines.
  await expect(paper(page)).toContainText('Account Ledger')
  await expect(paper(page)).toContainText('Opening Balance')
  await expect(paper(page)).toContainText('Closing Balance')
  await expect(page.getByRole('button', { name: 'Print' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Download PDF' })).toBeVisible()
  await expect(page.getByRole('radio', { name: 'Tally' }), 'a vendor has no layout switch').toHaveCount(0)
  await shot(page, 'vendor-ledger')

  // Print and Download are the PDF of this very sheet.
  await printMatchesScreen(page, page, '/portal/vendor/statement/pdf', (q) => expect(q.get('fy')).toBe(String(thisFy())))
  await downloadSaves(page, page, '/portal/vendor/statement/pdf')

  // Every way of picking the days; the closing balance is the older statement's.
  const all = await everyPeriod(page, auth, '/portal/vendor/statement', '', async () => (await call<{ closing: number }>(page, auth, 'get', '/portal/vendor/statement')).closing)
  await expectPaper(paper(page), all)
  // Print after a change of days is the PDF of the new days.
  await period(page).selectOption({ label: 'All time' })
  await expect(paper(page)).toContainText('Closing Balance')
  await printMatchesScreen(page, page, '/portal/vendor/statement/pdf', (q) => expect(q.get('all')).toBe('1'))

  // The bills and payments the ledger is made of are still on their own pages.
  await page.goto('/portal/bills')
  await expect(page.getByRole('heading', { level: 1, name: 'Bills' })).toBeVisible()

  // Month by month: a Ledger and a Financial year on each month.
  await page.goto('/portal/statement')
  await monthsOpenTheLedger(page, auth, '/portal/vendor/statement')
  void problems // the fixture fails the test on any console error, page error or 5xx answer
})

// ------------------------------------------------------------------ 2. the vendor: the states
test('the vendor: loading, an error and a reply in plain words, a 390 px phone, the dark theme and the keyboard', async ({ page }) => {
  test.setTimeout(300_000)
  await signedIn(page, 'vendor@demo.local')

  // Loading: the paper's own placeholder says so while the sheet is on its way.
  await page.route('**/api/v1/portal/vendor/statement/sheet*', async (route) => {
    await new Promise((r) => setTimeout(r, 2500))
    await route.continue()
  })
  await page.goto('/portal/statement')
  await expect(page.getByRole('status', { name: 'Loading the ledger' })).toBeVisible()
  await expect(paper(page)).toContainText('Account Ledger')
  await page.unroute('**/api/v1/portal/vendor/statement/sheet*')

  // An error in the server's own words (the longest ledgers are refused), with a way to try again.
  const refused = 'Choose a shorter period: this ledger has more than 5,000 entries in the period you chose.'
  await page.route('**/api/v1/portal/vendor/statement/sheet*', (route) => route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: refused } }) }))
  await period(page).selectOption({ label: 'All time' })
  const alert = page.getByRole('alert').filter({ hasText: 'Could not load this data' })
  await expect(alert).toContainText(refused)
  await shot(page, 'vendor-ledger-error')
  await page.unroute('**/api/v1/portal/vendor/statement/sheet*')
  await alert.getByRole('button', { name: 'Try again' }).click()
  await expect(alert).toBeHidden()
  await expect(paper(page)).toContainText('Closing Balance')

  // The keyboard: the period chooser takes the arrow keys, Tab moves on to the next control, the paper's box takes focus.
  await period(page).selectOption({ label: 'Financial year' })
  await expect(page.getByLabel('Financial year', { exact: true })).toBeVisible()
  await period(page).focus()
  const byKey = nextSheet(page, '/portal/vendor/statement', (q) => q.get('month') === thisMonth())
  await page.keyboard.press('ArrowDown')
  await byKey
  await expect(page.getByLabel('Month', { exact: true })).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Month', { exact: true })).toBeFocused()
  await period(page).selectOption({ label: 'Financial year' })
  await paper(page).focus()
  await expect(paper(page)).toBeFocused()

  // A 390 px phone: the page does not scroll sideways; the paper scrolls in its own box, and says so.
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByText('Scroll sideways to see the whole page.')).toBeVisible()
  const box = await paper(page).evaluate((el) => ({ own: el.scrollWidth > el.clientWidth, page: document.documentElement.scrollWidth <= window.innerWidth + 1 }))
  expect(box.own, 'the paper scrolls inside its own box').toBe(true)
  expect(box.page, 'the page itself does not scroll sideways').toBe(true)
  await page.getByRole('button', { name: 'Print' }).scrollIntoViewIfNeeded()
  await expect(page.getByRole('button', { name: 'Print' })).toBeInViewport()
  await paper(page).focus()
  const before = await paper(page).evaluate((el) => el.scrollLeft)
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => paper(page).evaluate((el) => el.scrollLeft)).toBeGreaterThan(before)
  await shot(page, 'vendor-ledger-phone')
  // The months on a phone: the buttons of a month stay on its card.
  const monthLedger = page.getByRole('button', { name: /^Ledger for [A-Z]/ }).first()
  await monthLedger.scrollIntoViewIfNeeded()
  await expect(monthLedger).toBeInViewport()
  await shot(page, 'vendor-months-phone')
  await page.setViewportSize({ width: 1440, height: 1000 })

  // The dark theme: the real switch turns it on and it is still there after a reload; the paper stays white, and nothing on the page falls short of the contrast a person needs.
  // (The page is loaded afresh at the desktop size: one that has just been stretched from the phone size is not drawn the way a person's is.)
  await page.getByRole('radio', { name: 'Dark', exact: true }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.reload()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(paper(page)).toContainText('Account Ledger')
  const ground = await paper(page).locator('[aria-label^="Page "]').first().evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(ground, 'the paper is white in the dark theme too').toMatch(/rgb\(255, 255, 255\)|rgba\(255, 255, 255, 1\)/)
  // The page has finished coming in (the slow software drawing of a test browser takes a few seconds over it), so what is measured and pictured is what a person sees.
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity), undefined, { timeout: 20_000 })
  await page.waitForTimeout(4000)
  const m = await page.evaluate(measureContrast, { root: 'main' })
  const bad = m.rows.filter((r) => ['text', 'placeholder', 'icon'].includes(r.kind) && r.ratio < r.need)
  expect(bad.map((r) => `${r.ratio}:1 (needs ${r.need}) ${r.kind} "${r.text}" ${r.fg} on ${r.bg}`), 'contrast of the page in the dark theme').toEqual([])
  await shot(page, 'vendor-ledger-dark')
})

// ------------------------------------------------------------------ 3. the distributor
test('the distributor: Money has a Ledger tab, the Tally layout with the company and with a dealer, Print is the PDF, and the bills have an Invoice link', async ({ page, problems }) => {
  test.setTimeout(300_000)
  const auth = await signedIn(page, 'distributor@demo.local')
  const company = nextSheet(page, '/portal/trade/ledger')
  await page.goto('/portal/money')
  await expect(page.getByRole('radio', { name: 'Statement', exact: true }), 'the tab is no longer called Statement').toHaveCount(0)
  await page.getByRole('radio', { name: 'Ledger', exact: true }).click()
  await expect(page).toHaveURL(/tab=statement/)
  const res = await company
  const q0 = new URL(res.url()).searchParams
  expect(q0.get('with')).toBe('company')
  expect(q0.get('fy')).toBe(String(thisFy()))
  const sheet = await sheetOf(res)
  expect(sheet).toMatchObject({ style: 'tally', books: 'seller' })
  expectPortalSheet(sheet)
  await expectPaper(paper(page), sheet)
  await expect(paper(page)).toContainText('Ledger Account')
  await expect(page.getByRole('radio', { name: 'Account', exact: true }), 'a partner has one layout: no switch').toHaveCount(0)
  await shot(page, 'distributor-ledger')
  await printMatchesScreen(page, page, '/portal/trade/ledger/pdf', (q) => {
    expect(q.get('with')).toBe('company')
    expect(q.get('fy')).toBe(String(thisFy()))
  })
  await downloadSaves(page, page, '/portal/trade/ledger/pdf')

  // Every way of picking the days; the closing balance is the older statement's.
  await everyPeriod(page, auth, '/portal/trade/ledger', '&with=company', async () => (await call<{ closing: number }>(page, auth, 'get', '/portal/trade/statement?with=company')).closing)

  // An empty stretch of days says so in words (the account began long after 2020).
  const empty = nextSheet(page, '/portal/trade/ledger', (q) => q.get('from') === '2020-02-01' && q.get('to') === '2020-02-29')
  await period(page).selectOption({ label: 'From – To' })
  await page.getByLabel('From', { exact: true }).fill('2020-02-01')
  await page.getByLabel('To', { exact: true }).fill('2020-02-29')
  const none = await sheetOf(await empty)
  expect(none.empty).toBe(true)
  await expect(paper(page)).toContainText('No entries in this period')
  await shot(page, 'distributor-ledger-empty')
  await period(page).selectOption({ label: 'Financial year' })

  // The account with a dealer: the With box offers the company and the dealers whose link is active.
  const withBox = page.getByLabel('With', { exact: true })
  const options = await withBox.locator('option').evaluateAll((os) => os.map((o) => ({ value: (o as HTMLOptionElement).value, text: (o.textContent || '').trim() })))
  expect(options[0]).toMatchObject({ value: 'company' })
  const dealer = options.find((o) => o.text.endsWith('(dealer)'))
  expect(dealer, 'the demo distributor has a dealer').toBeTruthy()
  const asked = nextSheet(page, '/portal/trade/ledger', (q) => q.get('with') === dealer!.value)
  await withBox.selectOption(dealer!.value)
  const theirs = await sheetOf(await asked)
  expect(theirs).toMatchObject({ style: 'tally', books: 'seller' })
  expectPortalSheet(theirs)
  // The paper names the dealer the way the books do (its shop name), which may differ from the person's name in the box.
  expect(words(theirs.party.name), 'the account holder is named').not.toBe('')
  expect(words(theirs.party.name), 'a dealer’s account is not the company’s').not.toBe(words(sheet.party.name))
  await expectPaper(paper(page), theirs)
  await printMatchesScreen(page, page, '/portal/trade/ledger/pdf', (q) => expect(q.get('with')).toBe(dealer!.value))
  // Its closing balance is the older statement's too.
  const allTime = nextSheet(page, '/portal/trade/ledger', (q) => q.get('all') === '1' && q.get('with') === dealer!.value)
  await period(page).selectOption({ label: 'All time' })
  const whole = await sheetOf(await allTime)
  expect(signed(whole.closing.amount, whole.closing.side)).toBe((await call<{ closing: number }>(page, auth, 'get', `/portal/trade/statement?with=${dealer!.value}`)).closing)

  // Month by month (the account with the company): a Ledger and a Financial year on each month.
  await page.goto('/portal/money?tab=months')
  await monthsOpenTheLedger(page, auth, '/portal/trade/ledger', 'company')

  // Company bills: each has an Invoice, which opens the company's invoice of that bill.
  await page.goto('/portal/buying?tab=bills')
  const invoice = page.getByRole('link', { name: /^Invoice / }).first()
  await expect(invoice).toBeVisible()
  await expect(invoice).toHaveAttribute('href', /^\/portal\/invoice\/bill\/[^/]+$/)
  await invoice.click()
  await expect(page).toHaveURL(/\/portal\/invoice\/bill\/[^/]+$/)
  void problems // the fixture fails the test on any console error, page error or 5xx answer
})

// ------------------------------------------------------------------ 4. the dealer
test('the dealer: the company’s account and its distributor’s account, each in the Tally layout, and the same closing balance as the statement', async ({ page, problems }) => {
  test.setTimeout(300_000)
  const auth = await signedIn(page, 'dealer@demo.local')
  const first = nextSheet(page, '/portal/trade/ledger')
  await page.goto('/portal/money?tab=statement')
  // The first account with anything on it (the company's, for this dealer, or else its distributor's).
  const own = await sheetOf(await first)
  expect(own).toMatchObject({ style: 'tally', books: 'seller' })
  expectPortalSheet(own)
  await expect(paper(page)).toContainText('Ledger Account')
  await shot(page, 'dealer-ledger')

  // The With box offers the company and the one distributor it buys from.
  const withBox = page.getByLabel('With', { exact: true })
  const options = await withBox.locator('option').evaluateAll((os) => os.map((o) => ({ value: (o as HTMLOptionElement).value, text: (o.textContent || '').trim() })))
  const distributor = options.find((o) => o.value !== 'company')
  expect(distributor, 'the demo dealer has a distributor').toBeTruthy()
  const asked = nextSheet(page, '/portal/trade/ledger', (q) => q.get('with') === distributor!.value)
  await withBox.selectOption(distributor!.value)
  const theirs = await sheetOf(await asked)
  expect(theirs).toMatchObject({ style: 'tally', books: 'seller' })
  expectPortalSheet(theirs)
  expect(theirs.owner.name, 'the seller on this account is not the dealer itself').not.toBe(theirs.party.name)
  await expectPaper(paper(page), theirs)
  await expect(paper(page)).toContainText('Closing Balance')
  await shot(page, 'dealer-ledger-distributor')
  await printMatchesScreen(page, page, '/portal/trade/ledger/pdf', (q) => expect(q.get('with')).toBe(distributor!.value))
  await downloadSaves(page, page, '/portal/trade/ledger/pdf')

  // All time: the same closing balance as the older statement with that distributor.
  const all = nextSheet(page, '/portal/trade/ledger', (q) => q.get('all') === '1' && q.get('with') === distributor!.value)
  await period(page).selectOption({ label: 'All time' })
  const whole = await sheetOf(await all)
  expect(whole.entries.length).toBeGreaterThan(0)
  expect(signed(whole.closing.amount, whole.closing.side)).toBe((await call<{ closing: number }>(page, auth, 'get', `/portal/trade/statement?with=${distributor!.value}`)).closing)
  // ...and with the company.
  const allCompany = nextSheet(page, '/portal/trade/ledger', (q) => q.get('all') === '1' && q.get('with') === 'company')
  await withBox.selectOption('company')
  const wholeCompany = await sheetOf(await allCompany)
  expect(signed(wholeCompany.closing.amount, wholeCompany.closing.side)).toBe((await call<{ closing: number }>(page, auth, 'get', '/portal/trade/statement?with=company')).closing)
  await expectPaper(paper(page), wholeCompany)
  // Each account has its own seller at the top: the company on its own, the distributor on the other; the account holder is the dealer on both.
  expect(theirs.owner.name, 'the distributor is the seller of its own account, the company of the other').not.toBe(wholeCompany.owner.name)
  expect(theirs.party.name).toBe(wholeCompany.party.name)

  // A dealer's Month by month has the same Ledger and Financial year buttons.
  await page.goto('/portal/money?tab=months')
  await monthsOpenTheLedger(page, auth, '/portal/trade/ledger', 'company')

  // A portal login can read no other partner's account by asking for it: the route answers 404 for an id that is not its own link.
  const other = await page.request.get(`/api/v1/portal/trade/ledger/sheet?with=000000000000000000000000`, auth)
  expect(other.status()).toBe(404)
  void problems // the fixture fails the test on any console error, page error or 5xx answer
})

// ------------------------------------------------------------------ 5. a link that has ended is not offered
test('an ended link: the company moves the dealer away, and neither side is offered the other’s ledger any more', async ({ browser, page }) => {
  test.setTimeout(420_000)
  const admin = await signedIn(page, 'admin@demo.local')
  const network = await call<{ items: { id: string; kind: string; name: string; distributor?: { id: string; name: string } | null }[] }>(page, admin, 'get', '/partners/network')
  const dealer = network.items.find((x) => x.kind === 'dealer' && x.distributor)
  expect(dealer, 'the demo dealer has a distributor').toBeTruthy()
  const distributorId = dealer!.distributor!.id

  const d = await anotherLogin(browser, 'distributor@demo.local')
  const r = await anotherLogin(browser, 'dealer@demo.local')
  // The terms the link had (paise, as the distributor's page gives them), set once the link has ended: what the company puts back at the end.
  let putBack: { creditDays: number; creditLimit: number; blockOverdue: boolean } | null = null
  try {
    // Before: both sides are offered each other.
    await d.page.goto('/portal/money?tab=statement')
    await expect(d.page.getByLabel('With', { exact: true }).locator('option', { hasText: `${dealer!.name} (dealer)` })).toHaveCount(1)
    await r.page.goto('/portal/money?tab=statement')
    await expect(r.page.getByLabel('With', { exact: true }).locator(`option[value="${distributorId}"]`)).toHaveCount(1)

    // The company ends the link (the dealer buys from the company only).
    const before = await call<{ items: { dealer: { id: string }; active: boolean; creditDays: number; creditLimit: number; blockOverdue: boolean }[] }>(d.page, d.auth, 'get', '/portal/trade/dealers')
    const was = before.items.find((i) => i.dealer.id === dealer!.id && i.active)
    expect(was, 'the distributor has the demo dealer, on credit terms').toBeTruthy()
    await call(page, admin, 'post', `/partners/network/${dealer!.id}/reassign`, { distributorId: null, reason: 'Made up for the ledger test' })
    putBack = { creditDays: was!.creditDays, creditLimit: was!.creditLimit, blockOverdue: was!.blockOverdue }

    // After: the distributor no longer has the dealer in its With box...
    await d.page.goto('/portal/money?tab=statement')
    await expect(d.page.getByRole('radio', { name: 'Ledger', exact: true })).toHaveAttribute('aria-checked', 'true')
    await expect(paper(d.page)).toBeVisible()
    await expect(d.page.getByLabel('With', { exact: true }).locator('option', { hasText: `${dealer!.name} (dealer)` })).toHaveCount(0)
    // ...and the dealer no longer has its distributor (what it still owes shows under Balances).
    await r.page.goto('/portal/money?tab=statement')
    await expect(paper(r.page)).toBeVisible()
    await expect(r.page.getByLabel('With', { exact: true })).toHaveCount(0)
    // The ledger routes refuse the ended link, both ways.
    const asDealer = await r.page.request.get(`/api/v1/portal/trade/ledger/sheet?with=${distributorId}`, r.auth)
    expect(asDealer.status()).toBe(404)
    const theirs = await call<{ items: { dealer: { id: string; name: string }; active: boolean }[] }>(d.page, d.auth, 'get', '/portal/trade/dealers')
    const link = theirs.items.find((i) => i.dealer.name === dealer!.name)
    expect(link?.active, 'the link has ended').toBe(false)
    const asDistributor = await d.page.request.get(`/api/v1/portal/trade/ledger/sheet?with=${link!.dealer.id}`, d.auth)
    expect(asDistributor.status()).toBe(404)
    // A link to the old distributor's statement (from Balances) still shows what was recorded, as a closed account, never as a ledger to choose.
    await r.page.goto(`/portal/money?tab=statement&with=${distributorId}`)
    await expect(r.page.getByText(/\(account closed\)/)).toBeVisible()
    await expect(r.page.getByRole('button', { name: 'Back to your ledger' })).toBeVisible()
    await shot(r.page, 'dealer-closed-account')
    await r.page.getByRole('button', { name: 'Back to your ledger' }).click()
    await expect(paper(r.page)).toBeVisible()
  } finally {
    // The demo company is shared with every spec that runs after this one on the same server (partner-invoice sells from this distributor to this dealer):
    // the company gives the dealer back to its distributor, on the terms it had (the route takes rupees). A failure here is checked below, never allowed to hide the test's own.
    // (Moving the dealer also cancelled its one waiting order to the distributor: nothing brings an order back, and no spec reads it.)
    if (putBack) await call(page, admin, 'post', `/partners/network/${dealer!.id}/reassign`, { distributorId, reason: 'Put back after the ledger test', creditDays: putBack.creditDays, creditLimit: putBack.creditLimit / 100, blockOverdue: putBack.blockOverdue }).catch(() => undefined)
    await d.ctx.close()
    await r.ctx.close()
  }
  const again = await call<{ current: { distributor: { id: string }; creditDays: number; creditLimit: number } | null }>(page, admin, 'get', `/partners/network/${dealer!.id}/reassign`)
  expect(again.current?.distributor.id, 'the dealer is back with its distributor for the specs that follow').toBe(distributorId)
  expect(again.current?.creditDays, 'on the terms it had').toBe(putBack!.creditDays)
  expect(again.current?.creditLimit).toBe(putBack!.creditLimit)
})
