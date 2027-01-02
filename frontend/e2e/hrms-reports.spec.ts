import type { APIRequestContext, Browser, BrowserContext, Locator, Page } from '@playwright/test'
import { test, expect, signIn, PASSWORD } from './fixtures'

/**
 * Human Resources, phase H7: HR Reports, Policies (with the read-only settings overview) and Roles & Permissions, plus the landing
 * tiles (docs/modules/hrms.md, "Phase H7"). HR (hr@demo.local) and the Super Admin (admin@demo.local) use them; a manager, Finance, an
 * employee, Sales and the three partner logins see none of it and their browsers never ask for it. The tests run in order and share their
 * browsers (one sign-in per person: the sign-in limit is 30 in 15 minutes). Every figure the page shows is compared with what the same
 * endpoint answers to the test itself: nothing here hardcodes a number. Set SHOTS to a folder to also take screenshots (desktop light
 * and phone dark) at the key moments.
 */

const stamp = () => String(Date.now() % 100000)
/** The smallest PDF a server accepts as a PDF (by its first bytes). */
const pdf = (text: string) => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n% ${text}\ntrailer<</Root 1 0 R>>\n%%EOF\n`)

type Who = { ctx: BrowserContext; api: BrowserContext; page: Page; problems: string[]; email: string; reqs: string[] }
type Res = { status: number; data: any; error?: { code?: string; message?: string; details?: any }; meta?: any } // eslint-disable-line @typescript-eslint/no-explicit-any
type Col = { key: string; label: string; type?: string }
type Def = { key: string; title: string; estimate?: boolean; exportable?: boolean; filters: { key: string; label: string; type: string; options?: { key: string; label: string }[] }[]; recordsEachLook?: boolean }
type Catalogue = { reports: Def[]; limits: { pageSize: number; exportRows: number; readRows: number }; note: string }

const who: Record<string, Who> = {}
/** Requests a test provokes on purpose (a stale edit, a refused look), by status. */
let expected = new Set<number>()
/** The requests to the three H7 areas: what a person who may not use them must never make. */
const H7 = /\/api\/v1\/hrms\/(reports|policies|access)(\/|\?|$)/

async function person(browser: Browser, email: string, { api = true }: { api?: boolean } = {}): Promise<Who> {
  const ctx = await browser.newContext()
  // The month-end backup reminder opens a dialog over an admin's page 2.5 s after it loads, in the first days of a month: "Remind me later".
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  const page = await ctx.newPage()
  const problems: string[] = []
  const reqs: string[] = []
  page.on('console', (m) => { if (m.type() === 'error' && !(expected.size && /status of (\d+)/.test(m.text()) && expected.has(Number(/status of (\d+)/.exec(m.text())?.[1])))) problems.push(`console: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', async (r) => {
    if (r.url().includes('/api/') && r.status() >= 400 && !expected.has(r.status())) problems.push(`http ${r.status()} ${r.request().method()} ${r.url()} ${(await r.text().catch(() => '')).slice(0, 240)}`)
  })
  page.on('request', (r) => { if (H7.test(r.url())) reqs.push(`${r.method()} ${new URL(r.url()).pathname}`) })
  await signIn(page, email)
  // `api` signs in on its own (a separate browser context): a second sign-in in the page's own context would replace the page's session cookie.
  return { ctx, api: api ? await browser.newContext() : ctx, page, problems, email, reqs }
}

// ----- The API, for what a test prepares and checks behind the page -----
const tokens: Record<string, string> = {}
async function bearer(w: Who, fresh = false) {
  if (!fresh && tokens[w.email]) return tokens[w.email]
  const res = await (w.api.request as APIRequestContext).post('/api/v1/auth/login', { data: { email: w.email, password: PASSWORD } })
  expect(res.ok(), `API sign-in of ${w.email}`).toBeTruthy()
  tokens[w.email] = (await res.json()).data.accessToken
  return tokens[w.email]
}
async function call(w: Who, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<Res> {
  const send = async (fresh: boolean) => w.api.request.fetch(`/api/v1${path}`, { method, headers: { authorization: `Bearer ${await bearer(w, fresh)}` }, ...(body !== undefined ? { data: body } : {}) })
  let r = await send(false)
  if (r.status() === 401) r = await send(true)
  const json = await r.json().catch(() => ({}))
  return { status: r.status(), data: json.data, error: json.error, meta: json.meta }
}
const ok = (r: Res, status = 200) => {
  expect(r.status, `${r.status}: ${JSON.stringify(r.error ?? '')}`).toBe(status)
  return r.data
}
const hr = () => who.hr
const admin = () => who.admin

/** Screenshots of the screen as it is: desktop light, then phone dark (also checks the page does not scroll sideways at 390 px). */
async function shot(page: Page, name: string, { scroll = false }: { scroll?: boolean } = {}) {
  const dir = process.env.SHOTS
  const sideways = async (label: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth), `${label}: the page scrolls sideways at 390 px`).toBeLessThanOrEqual(390)
  if (!dir) {
    await page.setViewportSize({ width: 390, height: 844 })
    await sideways(name)
    await page.setViewportSize({ width: 1440, height: 900 })
    return
  }
  const down = () => page.evaluate(() => document.querySelectorAll('[role=dialog] .overflow-y-auto').forEach((e) => { e.scrollTop = e.scrollHeight }))
  const up = () => page.evaluate(() => document.querySelectorAll('[role=dialog] .overflow-y-auto').forEach((e) => { e.scrollTop = 0 }))
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${dir}/${name}-desktop-light.png` })
  if (scroll) { await down(); await page.waitForTimeout(150); await page.screenshot({ path: `${dir}/${name}-desktop-light-end.png` }); await up() }
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${dir}/${name}-phone-dark.png` })
  if (scroll) { await down(); await page.waitForTimeout(150); await page.screenshot({ path: `${dir}/${name}-phone-dark-end.png` }); await up() }
  await sideways(name)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1440, height: 900 })
}

/** Controls of the page itself (not the menu) that are shorter than a finger on a phone. */
async function smallTargets(page: Page, within: Locator) {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(300)
  const small = await within.evaluate((root) => {
    const out: string[] = []
    root.querySelectorAll<HTMLElement>('button, a[href], select, input:not([type=hidden]):not([type=file]), textarea, [role=tab], [role=radio], [role=checkbox]').forEach((el) => {
      const r = el.getBoundingClientRect()
      const visible = r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
      if (visible && r.height < 35.5) out.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}" is ${Math.round(r.height)} px high`)
    })
    return out
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  return small
}

/** What a page must show for a value the server sent in a table cell (nothing is worked out: only grouping, Yes/No and a readable day). */
async function expectRows(region: Locator, cols: Col[], rows: Record<string, unknown>[], count: number, label: string) {
  const trs = region.locator('tbody tr')
  for (let i = 0; i < Math.min(count, rows.length); i++) {
    const cells = (await trs.nth(i).locator('th, td').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
    expect(cells, `${label}, row ${i + 1}: a cell for every column the server sent`).toHaveLength(cols.length)
    cols.forEach((c, j) => {
      const v = rows[i][c.key]
      const at = `${label}, row ${i + 1}, ${c.label}`
      if (v === null || v === undefined || v === '') expect(cells[j], at).toBe('—')
      else if (typeof v === 'boolean' || c.type === 'bool') expect(cells[j], at).toBe(v ? 'Yes' : 'No')
      else if (typeof v === 'number') expect(Math.abs(Number(cells[j].replace(/,/g, '')) - v), `${at}: ${cells[j]} is not ${v}`).toBeLessThanOrEqual(0.0051)
      else if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) expect(cells[j], at).toContain(String(v).slice(0, 4))
      else expect(cells[j], at).toBe(String(v).replace(/\s+/g, ' ').trim())
    })
  }
}

const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const main = (page: Page) => page.locator('main')
/** The big number of a one-figure tile, by its label. */
const figure = (page: Page, label: string) => page.locator('small', { hasText: new RegExp(`^${label}$`) }).locator('xpath=../b')
const regionOf = (page: Page) => page.getByRole('region', { name: /the rows of the report/ })
const runButton = (page: Page) => page.getByRole('button', { name: /^(Run the report|Apply the filters|Run it again)$/ })
const T: Record<string, string> = {}
let CAT: Catalogue
let LONG = ''

test.describe.configure({ mode: 'serial', timeout: 240_000 })

test.beforeAll(async ({ browser }) => {
  who.hr = await person(browser, 'hr@demo.local')
  who.admin = await person(browser, 'admin@demo.local')
})
test.afterAll(async () => {
  const bad = Object.entries(who).flatMap(([name, w]) => w.problems.map((p) => `${name}: ${p}`))
  await Promise.all(Object.values(who).flatMap((w) => [w.ctx.close(), w.api.close()]))
  expect(bad, bad.join('\n')).toEqual([])
})

// =====================================================================================================================
// HR Reports
// =====================================================================================================================

test('HR Reports: the page is built from the catalogue, and nothing runs until a report is chosen and run', async () => {
  const { page } = hr()
  CAT = ok(await call(hr(), 'GET', '/hrms/reports')) as Catalogue
  expect(CAT.reports.length).toBeGreaterThan(0)
  hr().reqs.length = 0
  await page.goto('/hrms/reports')
  await expect(page.getByRole('heading', { name: 'HR Reports', level: 1 })).toBeVisible()

  // In the menu, under Human Resources > Administration, for HR.
  const nav = menu(page)
  await expect(nav.getByRole('link', { name: 'HR Reports' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Policies' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Roles & Permissions' })).toBeVisible()

  // One card for each report the server lists, with its own words: not a list written in the page.
  const list = page.getByRole('list', { name: 'The reports' })
  await expect(list.getByRole('link')).toHaveCount(CAT.reports.length)
  for (const r of CAT.reports) await expect(list.getByRole('link', { name: `${r.title}${r.estimate ? ' (ESTIMATE)' : ''}${r.recordsEachLook ? ', every look is recorded' : ''}: open the report` })).toBeVisible()
  await expect(list.getByText('ESTIMATE', { exact: true })).toHaveCount(CAT.reports.filter((r) => r.estimate).length)
  await expect(list.getByText('Every look is recorded')).toHaveCount(CAT.reports.filter((r) => r.recordsEachLook).length)

  // Opening the page asked for the catalogue only: no report was run.
  expect(hr().reqs.filter((r) => !/^GET \/api\/v1\/hrms\/reports$/.test(r)), 'only the catalogue was read').toEqual([])
  await shot(page, 'reports-gallery')

  // An address with a report that is not in the catalogue is refused in words; a real one opens that report, and a run waits for the button.
  await page.goto('/hrms/reports?report=not_a_report')
  await expect(page.getByRole('alert').filter({ hasText: 'There is no report by that name' })).toBeVisible()
  await list.getByRole('link', { name: /Employee documents/ }).click()
  await expect(page).toHaveURL(/report=employee_documents/)
  hr().reqs.length = 0
  await expect(page.getByText('Nothing has been run yet')).toBeVisible()
  await page.waitForTimeout(600)
  expect(hr().reqs, 'no run before the button is pressed').toEqual([])
  // The Report box switches to another report in place.
  await page.getByLabel('Report', { exact: true }).selectOption(CAT.reports[1].key)
  await expect(page).toHaveURL(new RegExp(`report=${CAT.reports[1].key}`))
  await expect(page.getByText('Nothing has been run yet')).toBeVisible()
  await page.getByRole('link', { name: 'All reports' }).click()
  await expect(page).toHaveURL(/\/hrms\/reports$/)
})

test('HR Reports: every report can be chosen and run, with exactly the columns and the numbers the server sends', async () => {
  const { page } = hr()
  let compared = 0
  for (const def of CAT.reports) {
    await page.goto(`/hrms/reports?report=${def.key}`)
    await expect(page.getByRole('heading', { name: def.title, level: 2 })).toBeVisible()
    // The filters drawn are the catalogue's filters.
    const filters = page.getByRole('form', { name: `Filters for ${def.title}` })
    for (const f of def.filters) await expect(filters.getByText(f.label, { exact: true }).first(), `${def.key}: the ${f.label} filter`).toBeVisible()

    const ran = page.waitForResponse((r) => r.url().includes(`/api/v1/hrms/reports/${def.key}?`) && r.request().method() === 'GET')
    await runButton(page).click()
    expect((await ran).status(), `${def.key} runs`).toBe(200)
    const server = await call(hr(), 'GET', `/hrms/reports/${def.key}?page=1&limit=25`)
    const run = ok(server) as { columns: Col[]; rows: Record<string, unknown>[]; totals: unknown; notes: string[]; truncated: boolean }
    const total = server.meta.total as number

    await expect(page.getByText(new RegExp(`^${total} rows? in this report`))).toBeVisible()
    if (total === 0) {
      await expect(page.getByText('No rows match')).toBeVisible()
      continue
    }
    // Exactly the server's columns, in the server's order, and nothing else.
    const region = regionOf(page)
    await expect(region.locator('thead th')).toHaveText(run.columns.map((c) => c.label))
    await expect(region.locator('tbody tr')).toHaveCount(run.rows.length)
    // Every cell of the rows the page shows equals what the server sent (the first rows for each report, every row of a few).
    const every = ['employee_documents', 'announcements', 'asset_inventory', 'asset_book_value'].includes(def.key)
    await expectRows(region, run.columns, run.rows, every ? run.rows.length : 3, def.key)
    compared += 1
    // The server's notes are shown, whatever they say.
    for (const n of run.notes.slice(0, 2)) await expect(main(page).getByText(n, { exact: false }).first()).toBeVisible()
    if (def.key === 'asset_inventory') await shot(page, 'report-run-inventory')
  }
  expect(compared, 'at least three reports were compared cell by cell').toBeGreaterThanOrEqual(3)
})

test('HR Reports: a filter changes the result, and paging shows the server\'s pages', async () => {
  const { page } = hr()
  // Find, through the API, a filter value that changes the number of rows of a report.
  let pick: { def: Def; filter: string; label: string; option: string; optionLabel: string; all: number; some: number } | null = null
  for (const key of ['asset_inventory', 'employee_assets', 'asset_book_value', 'employee_documents', 'announcements']) {
    const def = CAT.reports.find((r) => r.key === key)
    if (!def || pick) continue
    const all = (await call(hr(), 'GET', `/hrms/reports/${key}?limit=1`)).meta.total as number
    for (const f of def.filters.filter((x) => x.type === 'enum' && x.options && !['by', 'who'].includes(x.key))) {
      for (const o of f.options!.slice(0, 12)) {
        if (pick) break
        const some = (await call(hr(), 'GET', `/hrms/reports/${key}?limit=1&${f.key}=${o.key}`)).meta.total as number
        if (some !== all) pick = { def, filter: f.key, label: f.label, option: o.key, optionLabel: o.label, all, some }
      }
    }
  }
  expect(pick, 'the demo data lets a filter change a report').not.toBeNull()
  const p = pick!
  await page.goto(`/hrms/reports?report=${p.def.key}`)
  await runButton(page).click()
  await expect(page.getByText(new RegExp(`^${p.all} rows? in this report`))).toBeVisible()
  // Changing a filter does not run anything by itself; the Download button waits for the run that matches the filters.
  const asked: string[] = []
  const watch = (r: { url(): string }) => { if (r.url().includes(`/api/v1/hrms/reports/${p.def.key}`)) asked.push(r.url()) }
  page.on('request', watch)
  await page.getByLabel(p.label, { exact: true }).selectOption({ label: p.optionLabel })
  await expect(page.getByText('The filters changed: the table below is still the earlier run.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Download CSV' })).toBeDisabled()
  await page.waitForTimeout(500)
  expect(asked, 'no request while a filter is being chosen').toEqual([])
  await runButton(page).click()
  await expect(page.getByText(new RegExp(`^${p.some} rows? in this report`))).toBeVisible()
  page.off('request', watch)
  expect(asked.length, 'one press is one run').toBe(1)
  expect(asked[0]).toContain(`${p.filter}=${p.option}`)
  await expect(page.getByRole('button', { name: 'Download CSV' })).toBeEnabled()

  // Paging, on a report that has more than one page.
  const big = CAT.reports.find((r) => r.key === 'employee_documents')!
  const first = await call(hr(), 'GET', `/hrms/reports/${big.key}?page=1&limit=25`)
  expect(first.meta.pages, 'the demo company has more than one page of employees').toBeGreaterThan(1)
  const second = await call(hr(), 'GET', `/hrms/reports/${big.key}?page=2&limit=25`)
  await page.goto(`/hrms/reports?report=${big.key}`)
  await runButton(page).click()
  const region = regionOf(page)
  await expect(page.getByText(`${first.meta.total} records · page 1 of ${first.meta.pages}`)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Previous page' })).toBeDisabled()
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.getByText(`${first.meta.total} records · page 2 of ${first.meta.pages}`)).toBeVisible()
  await expectRows(region, second.data.columns, second.data.rows, 3, 'page 2')
  // Keyboard focus is not lost to the top of the page by paging.
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY')
  // More rows on a page: the server's page size.
  await page.getByLabel('Rows per page').selectOption('50')
  const fifty = await call(hr(), 'GET', `/hrms/reports/${big.key}?page=1&limit=50`)
  await expect(page.getByText(`${fifty.meta.total} records · page 1 of ${fifty.meta.pages}`)).toBeVisible()
  await expect(region.locator('tbody tr')).toHaveCount(fifty.data.rows.length)
  await shot(page, 'report-paging')
})

test('HR Reports: the CSV downloads, says when it is cut short, and the book value report says ESTIMATE everywhere', async () => {
  const { page } = hr()
  const def = CAT.reports.find((r) => r.key === 'asset_inventory')!
  await page.goto(`/hrms/reports?report=${def.key}`)
  await runButton(page).click()
  const server = await call(hr(), 'GET', `/hrms/reports/${def.key}?page=1&limit=25`)
  await expect(page.getByText(new RegExp(`^${server.meta.total} rows? in this report`))).toBeVisible()
  // One press is one download.
  const exports: string[] = []
  const watch = (r: { url(): string }) => { if (/\/hrms\/reports\/[a-z_]+\/export/.test(r.url())) exports.push(r.url()) }
  page.on('request', watch)
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).dblclick()])
  expect(download.suggestedFilename()).toMatch(/^hr-report-asset-inventory-\d{4}-\d{2}-\d{2}\.csv$/)
  const text = (await (await import('node:fs/promises')).readFile((await download.path()) as string, 'utf8')).replace(/^\uFEFF/, '')
  const lines = text.split(/\r?\n/).filter(Boolean)
  const cols = server.data.columns as Col[]
  // The header row is the server's column labels; the first data row is the server's first row (text and Yes/No columns).
  expect(lines[0]).toBe(cols.map((c) => (/[",]/.test(c.label) ? `"${c.label.replace(/"/g, '""')}"` : c.label)).join(','))
  expect(lines).toHaveLength(server.meta.total + 1)
  const parsed = lines[1].match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'))
  cols.forEach((c, i) => {
    const v = server.data.rows[0][c.key]
    if (c.type === 'text') expect(parsed[i], `CSV first row, ${c.label}`).toBe(v === null || v === undefined ? '' : String(v))
    if (c.type === 'bool') expect(parsed[i], `CSV first row, ${c.label}`).toBe(v ? 'Yes' : 'No')
  })
  await page.waitForTimeout(300)
  expect(exports, 'a double press downloads once').toHaveLength(1)
  await expect(page.getByText(/holds every row of this report/)).toBeVisible()
  page.off('request', watch)

  // A file that stopped at its limit says so, with the server's own row count (forced here: the demo data is small).
  await page.route(/\/hrms\/reports\/asset_inventory\/export/, async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, headers: { ...res.headers(), 'x-truncated': 'true', 'x-row-count': String(CAT.limits.exportRows) } })
  })
  const [cut] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()])
  expect(cut.suggestedFilename()).toContain('asset-inventory')
  await expect(page.getByText(`The file holds the first ${CAT.limits.exportRows.toLocaleString('en-IN')} rows of this report.`).first()).toBeVisible()
  await page.unroute(/\/hrms\/reports\/asset_inventory\/export/)
  await shot(page, 'report-truncated')

  // A report of counts names no count of rows in its export note (a count would say records exist that the reader may not read).
  await page.goto('/hrms/reports?report=grievances')
  await runButton(page).click()
  await expect(page.getByText(/without a count of its rows/).first()).toBeVisible()

  // The book value report is an ESTIMATE, in the card, the panel, the totals, the table, the status line, the export note and the file name.
  const book = CAT.reports.find((r) => r.estimate)!
  expect(book.key).toBe('asset_book_value')
  await page.goto('/hrms/reports')
  await expect(page.getByRole('link', { name: `${book.title} (ESTIMATE): open the report` })).toBeVisible()
  await page.getByRole('link', { name: /Asset book value/ }).click()
  await expect(page.getByText('ESTIMATE: for planning only')).toBeVisible()
  await expect(main(page).getByText(/never an amount to recover/i).first()).toBeVisible()
  await runButton(page).click()
  await expect(page.getByText(/rows? in this report \(ESTIMATE\)/)).toBeVisible()
  await expect(page.getByText('Totals (ESTIMATE)')).toBeVisible()
  await expect(page.getByText('Estimate: every figure in this table is a planning estimate')).toBeVisible()
  await expect(regionOf(page)).toHaveAttribute('aria-label', /the rows of the report/)
  await expect(page.locator('caption', { hasText: 'Estimate' })).toHaveCount(1)
  await expect(page.getByText(/file name says ESTIMATE/).first()).toBeVisible()
  const [est] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()])
  expect(est.suggestedFilename()).toContain('ESTIMATE')
  await shot(page, 'report-book-value')
})

test('HR Reports: a report of counts shows only the columns the server sends, never what anyone wrote', async () => {
  const { page } = hr()
  for (const key of ['feedback', 'grievances']) {
    const def = CAT.reports.find((r) => r.key === key)!
    await page.goto(`/hrms/reports?report=${key}`)
    await runButton(page).click()
    const server = await call(hr(), 'GET', `/hrms/reports/${key}?page=1&limit=25`)
    const region = regionOf(page)
    await expect(region.locator('thead th')).toHaveText((server.data.columns as Col[]).map((c) => c.label))
    // No column of words: no subject, description, reply or name; and the demo tickets' own words are nowhere on the page.
    for (const c of server.data.columns as Col[]) expect(`${c.key} ${c.label}`, `${key}: ${c.label}`).not.toMatch(/subject|description|message|reply text|resolution text|sender|submitted by|email|phone/i)
    await expect(main(page)).not.toContainText('The office laptop is very slow')
    await expect(main(page)).not.toContainText('How my probation review was handled')
    await expect(main(page)).not.toContainText('Remarks made in team meetings')
    await expect(main(page)).not.toContainText('The air conditioning in the service bay')
    expect(def.exportable).toBeTruthy()
  }
  // A filter the server would refuse is caught first, in words beside the filter, and nothing is sent.
  await page.goto('/hrms/reports?report=grievances')
  await page.getByLabel('From', { exact: true }).fill('2027-03-01')
  await page.getByLabel('To', { exact: true }).fill('2027-01-01')
  await runButton(page).click()
  await expect(page.getByText('The end date is before the start date')).toBeVisible()
})

// =====================================================================================================================
// Policies
// =====================================================================================================================

test('Policies: a policy is created as a draft with its first version, once however fast the button is pressed', async () => {
  const { page } = hr()
  LONG = `Z${'q'.repeat(119)}`
  T.title = `Remote work policy ${stamp()}`
  const meta = ok(await call(hr(), 'GET', '/hrms/policies?limit=1'))
  expect(meta.filePurpose).toBe('hr.policy')
  await page.goto('/hrms/policies')
  await expect(page.getByRole('heading', { name: 'Policies', level: 1 })).toBeVisible()
  // The truthful line: employees read a policy only through a Company News announcement HR writes.
  await expect(main(page).getByText(meta.reach)).toBeVisible()
  await expect(main(page).getByText(/published to (all )?employees|employees (were|have been) (told|notified)/i)).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'HR settings overview' })).toBeVisible()
  await shot(page, 'policies-library')

  await page.getByRole('button', { name: 'New policy' }).first().click()
  const form = page.getByRole('dialog', { name: 'New policy' })
  await form.getByRole('button', { name: 'Create the policy' }).click()
  await expect(form.getByText('Write the policy title (at least 3 characters)')).toBeVisible()
  await expect(form.getByText('Choose a category', { exact: true })).toBeVisible()
  await form.getByLabel('Title').fill(T.title)
  await form.getByLabel('Category').selectOption({ label: meta.categories[1].label })
  await form.getByLabel('Summary (optional)').fill('How people work from home, and when.')
  await form.locator('input[type=file]').setInputFiles({ name: 'remote-work-v1.pdf', mimeType: 'application/pdf', buffer: pdf('first') })
  await expect(form.getByText('remote-work-v1.pdf', { exact: true })).toBeVisible()
  await expect(form.getByText(/· uploaded/)).toBeVisible()
  await shot(page, 'policy-new', { scroll: true })

  const posted: string[] = []
  const watch = (r: { url(): string; method(): string }) => { if (r.method() === 'POST' && /\/api\/v1\/hrms\/policies$/.test(r.url())) posted.push(r.url()) }
  page.on('request', watch)
  await form.getByRole('button', { name: 'Create the policy' }).dblclick()
  await expect(page.getByText('The policy was created as a draft with its first version')).toBeVisible()
  await page.waitForTimeout(400)
  page.off('request', watch)
  expect(posted, 'a double press creates one policy').toHaveLength(1)

  // The panel opens on the new policy, addressed by its id.
  const sheet = page.getByRole('dialog', { name: T.title })
  await expect(sheet).toBeVisible()
  T.id = /policy=([a-f0-9]{24})/.exec(page.url())?.[1] || ''
  expect(T.id).toHaveLength(24)
  await expect(sheet.getByText('Draft', { exact: true }).first()).toBeVisible()
  await expect(sheet.getByRole('tab', { name: 'Versions (1)' })).toBeVisible()
  await expect(sheet.getByRole('listitem', { name: /^Version 1/ })).toBeVisible()
  // Make current needs a version: it has one. Retire is offered, and History is a tab.
  await expect(sheet.getByRole('button', { name: 'Make current' })).toBeEnabled()
  const detail = ok(await call(hr(), 'GET', `/hrms/policies/${T.id}`))
  expect(detail.status).toBe('draft')
  expect(detail.versions).toHaveLength(1)
  // The truthful employee line, in the server's words, with a way to write the announcement.
  await expect(sheet.getByText(detail.publishAsAnnouncement.how)).toBeVisible()
  await expect(sheet.getByRole('link', { name: /Write an announcement in Company News/ })).toHaveAttribute('href', '/hrms/updates')
  await expect(sheet).not.toContainText(/published to (all )?employees|employees (were|have been) (told|notified|sent)|sent (by|via|through) (e-?mail|sms|whatsapp)|(e-?mailed|texted|whatsapped) (to )?(all )?employees/i)
  await shot(page, 'policy-sheet-draft', { scroll: true })
})

test('Policies: a second version is added once, a version opens through the audited opener, and nothing keeps the link', async () => {
  const { page, ctx } = hr()
  const sheet = page.getByRole('dialog', { name: T.title })
  await sheet.getByRole('button', { name: 'Add a version' }).click()
  const form = page.getByRole('dialog', { name: 'Add a version' })
  await form.getByRole('button', { name: 'Add the version' }).click()
  await expect(form.getByText('Choose the paper and wait for it to finish uploading')).toBeVisible()
  await form.locator('input[type=file]').setInputFiles({ name: 'remote-work-v2.pdf', mimeType: 'application/pdf', buffer: pdf('second') })
  await expect(form.getByText(/· uploaded/)).toBeVisible()
  await form.getByLabel('Note on this version (optional)').fill('Adds the core hours')
  const posted: string[] = []
  const watch = (r: { url(): string; method(): string }) => { if (r.method() === 'POST' && /\/versions$/.test(r.url())) posted.push(r.url()) }
  page.on('request', watch)
  await form.getByRole('button', { name: 'Add the version' }).dblclick()
  await expect(page.getByText('Version 2 was added')).toBeVisible()
  await page.waitForTimeout(400)
  page.off('request', watch)
  expect(posted, 'a double press adds one version').toHaveLength(1)
  await expect(sheet.getByRole('tab', { name: 'Versions (2)' })).toBeVisible()
  await expect(sheet.getByRole('listitem', { name: /^Version 2, the latest/ })).toContainText('remote-work-v2.pdf')
  await expect(sheet.getByRole('listitem', { name: /^Version 2/ })).toContainText('Adds the core hours')
  await expect(sheet.getByRole('listitem', { name: /^Version 1/ })).toContainText('remote-work-v1.pdf')

  // No link to a paper exists until Open is pressed.
  const opened: string[] = []
  page.on('request', (r) => { if (/\/versions\/\d+\/file$/.test(r.url())) opened.push(r.url()) })
  expect(opened).toEqual([])
  const asked = page.waitForRequest((r) => new RegExp(`/hrms/policies/${T.id}/versions/1/file$`).test(r.url()))
  const popup = ctx.waitForEvent('page')
  await sheet.getByRole('button', { name: 'Open version 1' }).click()
  const req = await asked
  const res = await (await req.response())!.json()
  const tab = await popup
  expect(res.data.url, 'the server gave a link').toBeTruthy()
  expect(res.data.expiresInSeconds).toBeGreaterThan(0)
  await tab.close()
  expect(opened, 'one press, one request to the opener').toHaveLength(1)
  // The page did not keep the link anywhere in what it shows.
  expect(await page.content()).not.toContain(res.data.url)
  expect(await page.evaluate(() => JSON.stringify([...Object.entries(localStorage), ...Object.entries(sessionStorage)]))).not.toContain(String(res.data.url).slice(0, 60))
  // The open is in the policy's history, recorded by the server.
  await sheet.getByRole('tab', { name: 'History' }).click()
  const history = sheet.getByRole('list', { name: 'History of the policy' })
  await expect(history.getByText('A version was opened').first()).toBeVisible()
  await expect(history.getByText('Version added').first()).toBeVisible()
  await expect(history.getByText('Created', { exact: true })).toBeVisible()
  await shot(page, 'policy-history')
})

test('Policies: make current, retire with a reason, and the history lists the steps', async () => {
  const { page } = hr()
  const sheet = page.getByRole('dialog', { name: T.title })
  await sheet.getByRole('tab', { name: /^Versions/ }).click()
  await sheet.getByRole('button', { name: 'Make current' }).click()
  const confirm = page.getByRole('dialog', { name: 'Make this policy current?' })
  await expect(confirm).toContainText('Nobody is told by this')
  await confirm.getByRole('button', { name: 'Make it current' }).click()
  await expect(page.getByText('The policy is now current')).toBeVisible()
  await expect(sheet.getByText('Current', { exact: true }).first()).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Retire…' })).toBeEnabled()
  expect(ok(await call(hr(), 'GET', `/hrms/policies/${T.id}`)).status).toBe('current')

  // Retire needs a reason: the confirm button waits for one.
  await sheet.getByRole('button', { name: 'Retire…' }).click()
  const retire = page.getByRole('dialog', { name: 'Retire this policy?' })
  await expect(retire.getByRole('button', { name: 'Retire the policy' })).toBeDisabled()
  await retire.getByLabel('Why is it retired?').fill('Replaced by the hybrid work policy')
  await shot(page, 'policy-retire')
  await retire.getByRole('button', { name: 'Retire the policy' }).click()
  await expect(page.getByText('The policy was retired')).toBeVisible()
  await expect(sheet.getByText('Why it was retired:')).toBeVisible()
  await expect(sheet.getByText('Replaced by the hybrid work policy')).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Make current' })).toHaveCount(0)
  await expect(sheet.getByRole('button', { name: 'Add a version' })).toBeDisabled()
  await expect(sheet.getByText(/A retired policy takes no new version/)).toBeVisible()
  // A retired policy goes back to draft, and is made current again.
  await sheet.getByRole('button', { name: 'Move back to draft' }).click()
  await page.getByRole('dialog', { name: 'Move this policy back to draft?' }).getByRole('button', { name: 'Move it to draft' }).click()
  await expect(page.getByText('The policy is back to draft')).toBeVisible()
  await sheet.getByRole('button', { name: 'Make current' }).click()
  await page.getByRole('dialog', { name: 'Make this policy current?' }).getByRole('button', { name: 'Make it current' }).click()
  await expect(page.getByText('The policy is now current')).toBeVisible()

  // The history lists each step, read from the audit log.
  await sheet.getByRole('tab', { name: 'History' }).click()
  const history = sheet.getByRole('list', { name: 'History of the policy' })
  const audit = ok(await call(hr(), 'GET', `/hrms/policies/${T.id}/history?page=1&limit=10`)) as { items: { action: string; changes: { status?: { from: string; to: string } } | null }[] }
  await expect(history.getByRole('listitem').first()).toBeVisible()
  await expect(history.getByText('Status changed')).toHaveCount(audit.items.filter((a) => a.action === 'hrms.policy.status').length)
  await expect(history.getByText('Version added')).toHaveCount(audit.items.filter((a) => a.action === 'hrms.policy.version').length)
  const WORD: Record<string, string> = { draft: 'Draft', current: 'Current', retired: 'Retired' }
  for (const a of audit.items.filter((x) => x.action === 'hrms.policy.status')) await expect(history.getByText(`${WORD[a.changes!.status!.from]} → ${WORD[a.changes!.status!.to]}`).first()).toBeVisible()
  // Closing the panel leaves the list with the new status; the address loses the policy.
  await sheet.getByRole('button', { name: 'Close' }).first().click()
  await expect(page).not.toHaveURL(/policy=/)
  const list = page.getByRole('list', { name: 'Policies' })
  const counts = ok(await call(hr(), 'GET', '/hrms/policies?limit=1')).counts
  await expect(page.getByRole('radio', { name: new RegExp(`^Current \\(${counts.current}\\)`) })).toBeVisible()
  await expect(page.getByRole('radio', { name: new RegExp(`^All \\(${counts.all}\\)`) })).toBeVisible()
  await expect(page.getByRole('table').or(list).first()).toBeVisible()
})

test('Policies: an edit made on an old copy is refused in the server\'s words, and the panel reads the policy again', async () => {
  const { page } = hr()
  T.title2 = `Conduct policy ${stamp()}`
  const meta = ok(await call(hr(), 'GET', '/hrms/policies?limit=1'))
  const made = ok(await call(hr(), 'POST', '/hrms/policies', { title: T.title2, category: meta.categories[0].key, summary: 'Draft without a paper' }), 201)
  T.id2 = made.id
  await page.goto(`/hrms/policies?policy=${T.id2}`)
  const sheet = page.getByRole('dialog', { name: T.title2 })
  await expect(sheet).toBeVisible()
  // Make current is not offered without a version, and says why.
  await expect(sheet.getByRole('button', { name: 'Make current' })).toBeDisabled()
  await expect(sheet.getByText('Add a version first: a policy is made current only when it has a paper.')).toBeVisible()
  await expect(sheet.getByText('No version yet')).toBeVisible()

  // Another session changes the policy first.
  const changed = `${T.title2} (renamed)`
  ok(await call(hr(), 'PATCH', `/hrms/policies/${T.id2}`, { rev: made.rev, title: changed }))
  const stale = await call(hr(), 'PATCH', `/hrms/policies/${T.id2}`, { rev: made.rev, title: 'Never saved' })
  expect(stale.status).toBe(409)
  expected = new Set([409])
  await sheet.getByRole('button', { name: 'Edit details' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit the policy' })
  await edit.getByLabel('Summary').fill('My change, made on an old copy')
  await edit.getByRole('button', { name: 'Save the changes' }).click()
  const alert = sheet.getByRole('alert').filter({ hasText: 'Your change was not made' })
  await expect(alert).toBeVisible()
  await expect(alert).toContainText(stale.error!.message!)
  // The panel shows the policy as the server has it now.
  await expect(page.getByRole('dialog', { name: changed })).toBeVisible()
  await expect(sheet.getByText('Draft without a paper')).toBeVisible()
  await expect(sheet.getByText('My change, made on an old copy')).toHaveCount(0)
  expected = new Set()
  await shot(page, 'policy-conflict')
  // Doing it again on the fresh copy works.
  await sheet.getByRole('button', { name: 'Edit details' }).click()
  await page.getByRole('dialog', { name: 'Edit the policy' }).getByLabel('Summary').fill('Changed on the fresh copy')
  await page.getByRole('dialog', { name: 'Edit the policy' }).getByRole('button', { name: 'Save the changes' }).click()
  await expect(page.getByText('The policy was changed')).toBeVisible()
  await expect(sheet.getByText('Changed on the fresh copy')).toBeVisible()
  await expect(sheet.getByRole('alert').filter({ hasText: 'Your change was not made' })).toHaveCount(0)
})

test('Policies: a link to the page already open changes the policy shown, the status filter comes from the address, and a made-up id opens nothing', async () => {
  const { page } = hr()
  await page.goto(`/hrms/policies?policy=${T.id}`)
  await expect(page.getByRole('dialog', { name: T.title })).toBeVisible()
  // A link to this same page, with another policy: the panel follows the address.
  await page.evaluate((id) => { window.history.pushState({}, '', `/hrms/policies?policy=${id}`); window.dispatchEvent(new PopStateEvent('popstate')) }, T.id2)
  await expect(page.getByRole('dialog', { name: /Conduct policy/ })).toBeVisible()
  await expect(page.getByRole('dialog', { name: T.title })).toHaveCount(0)
  await page.getByRole('dialog', { name: /Conduct policy/ }).getByRole('button', { name: 'Close' }).first().click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // An id that is not an id is not used; nothing is asked for it.
  hr().reqs.length = 0
  await page.goto('/hrms/policies?policy=../../etc/passwd')
  await expect(page.getByRole('heading', { name: 'Policies', level: 1 })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(hr().reqs.filter((r) => /policies\/\.\./.test(r)), 'the address bar value was not used as an id').toEqual([])
  // The status filter is in the address and follows it.
  await page.goto('/hrms/policies?status=draft')
  const counts = ok(await call(hr(), 'GET', '/hrms/policies?limit=1')).counts
  await expect(page.getByRole('radio', { name: new RegExp(`^Draft \\(${counts.draft}\\)`) })).toBeChecked()
  const drafts = ok(await call(hr(), 'GET', '/hrms/policies?status=draft&limit=50')) as { items: { title: string }[] }
  for (const d of drafts.items) await expect(main(page).getByText(d.title).first()).toBeVisible()
  await expect(main(page).getByText(T.title, { exact: true })).toHaveCount(0) // that one is current
  // Words in the title narrow the list.
  await page.getByRole('radio', { name: /^All/ }).click()
  await page.getByLabel('Search the policy titles').fill('Conduct policy')
  await expect(main(page).getByText(T.title, { exact: true })).toHaveCount(0)
  await expect(main(page).getByText(/Conduct policy/).first()).toBeVisible()
  await page.getByLabel('Search the policy titles').fill('no policy has these words qzx')
  await expect(page.getByText('No policy matches')).toBeVisible()
  await page.getByRole('button', { name: 'Clear the filters' }).click()
  await expect(page.getByText('No policy matches')).toHaveCount(0)
})

test('Policies: the HR settings overview is read only, matches the server, and every link leads to a real page', async () => {
  const { page } = hr()
  const overview = ok(await call(hr(), 'GET', '/hrms/policies/settings')) as { readOnly: boolean; note: string; sections: { key: string; title: string; where: string; lastChanged: { at: string; by: string | null } | null }[] }
  expect(overview.readOnly).toBe(true)
  await page.goto('/hrms/policies')
  await page.getByRole('link', { name: 'HR settings overview' }).click()
  await expect(page).toHaveURL(/\/hrms\/policies\/settings$/)
  await expect(page.getByRole('heading', { name: 'HR settings overview', level: 1 })).toBeVisible()
  await expect(main(page).getByText(overview.note)).toBeVisible()
  for (const s of overview.sections) {
    await expect(page.getByRole('heading', { name: s.title }).or(main(page).getByText(s.title, { exact: true })).first(), s.key).toBeVisible()
    // Each section links to the place the server says the setting is changed.
    const link = main(page).locator(`a[href="${s.where}"]`).first()
    await expect(link, `${s.key} links to ${s.where}`).toBeVisible()
    if (s.lastChanged) await expect(main(page).getByText(s.lastChanged.by || '').first()).toBeVisible()
  }
  if (overview.sections.some((s) => !s.lastChanged)) await expect(main(page).getByText('No change recorded').first()).toBeVisible()
  // Read only: nothing to type into, and no button that saves.
  await expect(main(page).locator('input, select, textarea')).toHaveCount(0)
  const buttons = await main(page).getByRole('button').allInnerTexts()
  expect(buttons.map((b) => b.trim()).filter(Boolean)).toEqual(['Read the settings again'])
  await shot(page, 'policy-settings')
  // The links lead somewhere real: a page with its own heading, not the HR-only message and not a missing page.
  for (const where of [...new Set(overview.sections.map((s) => s.where))]) {
    await page.goto(where)
    await expect(page.locator('h1').first(), where).toBeVisible()
    await expect(page.getByText('This page is for HR only')).toHaveCount(0)
    await expect(page.getByText(/page (was )?not found|404/i)).toHaveCount(0)
    expect(new URL(page.url()).pathname, where).toBe(new URL(where, 'http://x').pathname)
  }
})

// =====================================================================================================================
// Roles & Permissions and the landing page
// =====================================================================================================================

test('Roles & Permissions: read only, holders and counts equal the server\'s, a refused look shows its words and Try again', async () => {
  const { page } = hr()
  const access = ok(await call(hr(), 'GET', '/hrms/access'))
  expect(access.readOnly).toBe(true)
  await page.goto('/hrms/access')
  await expect(page.getByRole('heading', { name: 'Roles & Permissions', level: 1 })).toBeVisible()
  await expect(main(page).getByText(access.note)).toBeVisible()
  // The counts and the holders are the server's.
  await expect(figure(page, 'People with the HR rights')).toHaveText(String(access.manage.total))
  await expect(figure(page, 'Of them, switched on')).toHaveText(String(access.manage.active))
  await expect(figure(page, 'Employees with the employee functions')).toHaveText(String(access.self.total))
  const holders = page.getByRole('region', { name: 'People who hold the HR rights' }).locator('tbody tr')
  await expect(holders).toHaveCount(access.manage.holders.length)
  for (const [i, h] of (access.manage.holders as { name: string; role: { name: string } }[]).entries()) {
    await expect(holders.nth(i).locator('th')).toHaveText(h.name)
    await expect(holders.nth(i)).toContainText(h.role.name)
  }
  const byRole = page.getByRole('region', { name: 'Employees with the employee functions, by role' }).locator('tbody tr')
  await expect(byRole).toHaveCount(access.self.byRole.length)
  for (const [i, r] of (access.self.byRole as { roleName: string; count: number }[]).entries()) {
    await expect(byRole.nth(i).locator('th')).toHaveText(r.roleName)
    await expect(byRole.nth(i).locator('td')).toHaveText(String(r.count))
  }
  const roles = page.getByRole('region', { name: 'Roles of the company' }).locator('tbody tr')
  await expect(roles).toHaveCount(access.roles.length)
  for (const [i, r] of (access.roles as { name: string; inLock: boolean; members: number }[]).entries()) {
    await expect(roles.nth(i)).toContainText(r.inLock ? 'Inside the lock' : 'Outside the lock')
    await expect(roles.nth(i).locator('td').last()).toHaveText(String(r.members))
  }
  for (const rule of access.lock.rules as string[]) await expect(main(page).getByText(rule, { exact: true })).toBeVisible()
  // HR is told plainly that only the Super Admin gives the HR rights or changes an HR or admin role, and is given no link to do it.
  await expect(main(page).getByText('Only the Super Admin gives anyone the HR rights or changes an HR or admin role.')).toBeVisible()
  await expect(main(page).getByRole('link', { name: /Open Team/ })).toHaveCount(0)
  // Read only.
  await expect(main(page).locator('input, select, textarea')).toHaveCount(0)
  expect((await main(page).getByRole('button').allInnerTexts()).map((b) => b.trim())).toEqual(['Read it again'])
  await shot(page, 'access', { scroll: true })

  // A look that could not be recorded is refused: the page says so in the server's words and offers Try again.
  const words = 'It was not opened because the look could not be recorded. Try again.'
  expected = new Set([503])
  await page.route('**/api/v1/hrms/access', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'AUDIT_UNAVAILABLE', message: words } }) }))
  await page.goto('/hrms/access')
  const refused = page.getByRole('alert').filter({ hasText: words })
  // A reload starts the whole app again (sign-in check, menu, page): allow it time on a busy machine.
  await expect(refused).toBeVisible({ timeout: 20_000 })
  await expect(main(page).getByText('People who hold the HR rights')).toHaveCount(0)
  await shot(page, 'access-refused')
  await page.unroute('**/api/v1/hrms/access')
  expected = new Set()
  await refused.getByRole('button', { name: 'Try again' }).click()
  await expect(figure(page, 'People with the HR rights')).toBeVisible()
  await expect(page.getByRole('alert').filter({ hasText: words })).toHaveCount(0)
})

test('the Human Resources landing page has tiles for documents, exits, settlements and policies, with the counts of the overview', async () => {
  const { page } = hr()
  const o = ok(await call(hr(), 'GET', '/hrms/overview'))
  await page.goto('/hrms')
  const tile = (title: string) => page.getByRole('link', { name: `${title}: open` })
  const value = (t: Locator, label: string) => t.locator('dt', { hasText: new RegExp(`^${label}$`) }).locator('xpath=following-sibling::dd')

  const docs = tile('Employee Documents')
  await expect(docs).toHaveAttribute('href', '/hrms/documents?tab=missing')
  await expect(value(docs, 'Employees with a paper missing')).toHaveText(String(o.documents.employeesMissing))
  await expect(value(docs, 'Papers missing in all')).toHaveText(String(o.documents.missing))
  await expect(value(docs, 'Papers required of everyone')).toHaveText(String(o.documents.required))

  const pol = tile('Policies')
  await expect(pol).toHaveAttribute('href', '/hrms/policies')
  await expect(value(pol, 'Current')).toHaveText(String(o.policies.current))
  await expect(value(pol, 'Drafts')).toHaveText(String(o.policies.draft))

  // The exit and settlement tiles are the other phases' own; where their figures are the same figures as the overview's, they agree.
  const exit = tile('Exit Management')
  await expect(value(exit, 'Open resignations')).toHaveText(String(o.exits.open))
  await expect(value(exit, 'Past the last working day')).toHaveText(String(o.exits.overdue))
  const fin = tile('Full & Final Settlement')
  await expect(value(fin, 'Waiting for HR approval')).toHaveText(String(o.settlements.awaitingHrApproval))
  await expect(value(fin, 'Waiting for the Super Admin')).toHaveText(String(o.settlements.awaitingSuperAdminApproval))
  await expect(value(fin, 'Waiting for payment')).toHaveText(String(o.settlements.awaitingPayment))
  // The tiles of the other areas are still there.
  for (const t of ['Company News & Announcements', 'Company Events', 'Complaints & Grievances', 'Asset Management', 'Audit History']) await expect(tile(t)).toBeVisible()
  // Each tile leads to its page.
  await pol.click()
  await expect(page).toHaveURL(/\/hrms\/policies$/)
  await page.goBack()
  await docs.click()
  await expect(page).toHaveURL(/\/hrms\/documents\?tab=missing$/)
  await page.goto('/hrms')
  await shot(page, 'landing')
})

// =====================================================================================================================
// The Super Admin, and everyone else
// =====================================================================================================================

test('the Super Admin uses all three pages; only the Super Admin is offered the link to change roles', async () => {
  const { page } = admin()
  await page.goto('/hrms/reports?report=employee_documents')
  await runButton(page).click()
  const server = await call(admin(), 'GET', '/hrms/reports/employee_documents?page=1&limit=25')
  await expect(page.getByText(new RegExp(`^${server.meta.total} rows? in this report`))).toBeVisible()
  await expectRows(regionOf(page), server.data.columns, server.data.rows, 3, 'admin employee_documents')

  await page.goto(`/hrms/policies?policy=${T.id}`)
  const sheet = page.getByRole('dialog', { name: T.title })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('Current', { exact: true }).first()).toBeVisible()
  await sheet.getByRole('button', { name: 'Close' }).first().click()
  await page.goto('/hrms/policies/settings')
  await expect(page.getByRole('heading', { name: 'HR settings overview', level: 1 })).toBeVisible()

  await page.goto('/hrms/access')
  await expect(page.getByRole('heading', { name: 'Roles & Permissions', level: 1 })).toBeVisible()
  const link = main(page).getByRole('link', { name: /Open Team/ })
  await expect(link).toBeVisible()
  await expect(link).toHaveAttribute('href', '/team')
  await expect(main(page).getByText('Only the Super Admin gives anyone the HR rights or changes an HR or admin role.')).toHaveCount(0)
  await shot(page, 'access-superadmin')
  const nav = menu(page)
  for (const name of ['HR Reports', 'Policies', 'Roles & Permissions']) await expect(nav.getByRole('link', { name })).toBeVisible()
})

for (const email of ['manager@demo.local', 'finance@demo.local', 'staff@demo.local', 'sales@demo.local', 'vendor@demo.local', 'distributor@demo.local', 'dealer@demo.local']) {
  test(`${email} sees none of HR Reports, Policies or Roles & Permissions, and asks for none of them`, async ({ browser }) => {
    const w = await person(browser, email, { api: false })
    try {
      const { page } = w
      w.reqs.length = 0
      // The menu (or a partner's own portal menu) never offers them.
      await expect(page.locator('h1, h2, [role=navigation]').first()).toBeVisible()
      await page.waitForTimeout(600)
      for (const name of ['HR Reports', 'Policies', 'Roles & Permissions', 'Human Resources']) await expect(page.getByRole('link', { name, exact: true }), `${email}: ${name} in the menu`).toHaveCount(0)
      // An address typed in is answered with the HR-only message, or sent elsewhere; the page itself never loads.
      for (const path of ['/hrms/reports', '/hrms/reports?report=employee_documents', '/hrms/policies', '/hrms/policies/settings', '/hrms/access']) {
        await page.goto(path)
        await page.waitForTimeout(500)
        const stayed = new URL(page.url()).pathname === new URL(path, 'http://x').pathname
        if (stayed) await expect(page.getByText('This page is for HR only'), `${email} at ${path}`).toBeVisible()
        for (const heading of ['HR Reports', 'Policies', 'Roles & Permissions']) await expect(page.getByRole('heading', { name: heading, level: 1 }), `${email} at ${path}`).toHaveCount(0)
        await expect(page.getByRole('button', { name: /New policy|Run the report|Download CSV/ })).toHaveCount(0)
      }
      expect(w.reqs, `${email} made a request to HR Reports, Policies or Roles & Permissions`).toEqual([])
      if (email === 'manager@demo.local') await shot(page, 'not-for-managers')
    } finally {
      expect(w.problems, w.problems.join('\n')).toEqual([])
      await w.ctx.close()
    }
  })
}

// =====================================================================================================================
// On a phone
// =====================================================================================================================

test('on a phone (390 x 844, dark): no sideways scroll, finger-sized controls, and a long title stays inside', async () => {
  const { page } = hr()
  await page.emulateMedia({ colorScheme: 'dark' })
  const long = ok(await call(hr(), 'POST', '/hrms/policies', { title: LONG, category: ok(await call(hr(), 'GET', '/hrms/policies?limit=1')).categories[0].key }), 201)
  T.longId = long.id
  const sideways = async (label: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth), `${label}: sideways scroll`).toBeLessThanOrEqual(390)
  const pages: { name: string; path: string; act?: () => Promise<void> }[] = [
    { name: 'reports gallery', path: '/hrms/reports' },
    { name: 'a report, run', path: '/hrms/reports?report=employee_documents', act: async () => { await runButton(page).click(); await expect(regionOf(page)).toBeVisible() } },
    { name: 'the book value report, run', path: '/hrms/reports?report=asset_book_value', act: async () => { await runButton(page).click(); await expect(regionOf(page)).toBeVisible() } },
    { name: 'policies', path: '/hrms/policies' },
    { name: 'settings overview', path: '/hrms/policies/settings' },
    { name: 'access', path: '/hrms/access' },
    { name: 'landing', path: '/hrms' },
  ]
  await page.setViewportSize({ width: 390, height: 844 })
  for (const p of pages) {
    await page.goto(p.path)
    await expect(page.locator('h1').first()).toBeVisible()
    if (p.act) await p.act()
    await page.waitForTimeout(400)
    await sideways(p.name)
    const small = await smallTargets(page, main(page))
    await page.setViewportSize({ width: 390, height: 844 })
    expect(small, `${p.name}: controls shorter than 36 px`).toEqual([])
  }
  // A wide table scrolls inside its own labelled, focusable region.
  await page.goto('/hrms/reports?report=employee_documents')
  await runButton(page).click()
  const region = regionOf(page)
  await expect(region).toHaveAttribute('tabindex', '0')
  await sideways('report table')
  // The long title with no spaces: in the list, in the panel.
  await page.goto('/hrms/policies')
  const card = page.getByRole('list', { name: 'Policies' }).getByRole('button', { name: new RegExp(`^${LONG.slice(0, 20)}`) })
  await expect(card).toBeVisible()
  await sideways('policy list')
  const box = await card.boundingBox()
  expect(box!.x + box!.width, 'the card stays inside the screen').toBeLessThanOrEqual(390)
  await card.click()
  const sheet = page.getByRole('dialog', { name: LONG })
  await expect(sheet).toBeVisible()
  await page.waitForTimeout(400)
  await sideways('policy panel')
  const fits = await sheet.evaluate((el) => {
    const all = [el, ...el.querySelectorAll<HTMLElement>('*')]
    return all.filter((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX === 'visible' && n.clientWidth > 0).map((n) => `${n.tagName.toLowerCase()} ${n.textContent?.slice(0, 30)}`)
  })
  expect(fits, 'nothing in the panel is wider than its box').toEqual([])
  const sheetBox = await sheet.boundingBox()
  expect(sheetBox!.x + sheetBox!.width).toBeLessThanOrEqual(390.5)
  const smallInSheet = await smallTargets(page, sheet)
  await page.setViewportSize({ width: 390, height: 844 })
  expect(smallInSheet, 'the panel: controls shorter than 36 px').toEqual([])
  await shot(page, 'policy-long-title')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1440, height: 900 })
})

// =====================================================================================================================
// Review round of the screens: what a refused run, a quick double press, a closed panel and a long title must do
// =====================================================================================================================

test('HR Reports: a run that is refused while an earlier run is on screen says so, keeps the rows labelled as the earlier run, and Try again asks once', async () => {
  const { page } = hr()
  await page.goto('/hrms/reports?report=employee_documents')
  await runButton(page).click()
  const server = await call(hr(), 'GET', '/hrms/reports/employee_documents?page=1&limit=25')
  await expect(page.getByText(new RegExp(`^${server.meta.total} rows? in this report`))).toBeVisible()
  await expect(regionOf(page)).toBeVisible()

  // The server refuses the next run (an audited look that could not be recorded): the old table must not pass for the new run.
  const words = 'It was not opened because the look could not be recorded. Try again.'
  const url = /\/api\/v1\/hrms\/reports\/employee_documents\?/
  expected = new Set([503])
  await page.route(url, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'AUDIT_UNAVAILABLE', message: words } }) }))
  await page.getByRole('button', { name: 'Run it again' }).click()
  const refused = page.getByRole('alert').filter({ hasText: words })
  await expect(refused).toBeVisible()
  await expect(page.getByText('This run was refused: the rows below are from the earlier run.')).toBeVisible()
  await expect(page.getByText(/rows? in this report/)).toHaveCount(0)
  await expect(regionOf(page)).toBeVisible()
  await shot(page, 'report-run-refused')

  // Try again: one request however fast it is pressed (each one is a recorded look), and it is still refused while the server refuses.
  let asked = 0
  const count = (r: { url(): string }) => { if (url.test(r.url())) asked += 1 }
  page.on('request', count)
  await refused.getByRole('button', { name: 'Try again' }).dblclick()
  await expect(refused).toBeVisible()
  await page.waitForTimeout(400)
  page.off('request', count)
  expect(asked, 'a double press of Try again is one request').toBe(1)

  // Once the server answers again, the refusal goes and the status line is the run's own.
  await page.unroute(url)
  expected = new Set()
  await refused.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText(new RegExp(`^${server.meta.total} rows? in this report`))).toBeVisible()
  await expect(page.getByRole('alert').filter({ hasText: words })).toHaveCount(0)
  await expect(page.getByText('This run was refused')).toHaveCount(0)
})

test('HR Reports: the people who have not answered an announcement, whose title is long and has no spaces, is named above the figures and stays inside the screen', async () => {
  const { page } = hr()
  const listed = await call(hr(), 'GET', '/hrms/announcements?limit=1')
  const first = (Array.isArray(listed.data) ? listed.data : listed.data?.items)?.[0]
  expect(first?.category, 'the demo company has an announcement to take a category from').toBeTruthy()
  const head = `Longannouncement${stamp()}`
  const title = `${head}${'x'.repeat(120)}`
  const made = ok(await call(hr(), 'POST', '/hrms/announcements', { title, body: 'A notice that asks everyone to acknowledge it.', category: first.category, ackRequired: true, publish: 'now' }), 201)
  expect(made.id).toBeTruthy()

  await page.goto('/hrms/reports?report=announcements')
  await page.getByLabel('One announcement: name who has not answered: search', { exact: true }).fill(head)
  await page.getByRole('list', { name: /matching announcements/ }).getByRole('button', { name: new RegExp(head) }).click()
  await runButton(page).click()
  const server = await call(hr(), 'GET', `/hrms/reports/announcements?announcementId=${made.id}&page=1&limit=25`)
  expect(server.data.totals.announcement, 'the server names the announcement in its totals').toBe(title)
  await expect(page.getByText(new RegExp(`^${server.meta.total} rows? in this report`))).toBeVisible()
  // The title is labelled as the announcement the list is about (it is not a loose line among the notes), and it is whole.
  const about = main(page).locator('p', { hasText: 'Announcement:' }).filter({ hasText: title })
  await expect(about).toHaveCount(1)
  await expect(about.locator('b')).toHaveText(title)
  await expect(main(page).getByRole('heading', { name: 'Totals' })).toBeVisible()
  // On a phone the unbroken title wraps inside the screen.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the long title makes the page scroll sideways').toBeLessThanOrEqual(390)
  const box = await about.boundingBox()
  expect(box!.x + box!.width, 'the title stays inside the screen').toBeLessThanOrEqual(390)
  await shot(page, 'report-announcement-people')
  await page.setViewportSize({ width: 1440, height: 900 })
})

test('Policies: "Read the settings again" and Roles & Permissions "Read it again" ask once however fast they are pressed, and the keyboard stays on the button', async () => {
  const { page } = hr()
  for (const [path, name] of [['/hrms/policies/settings', 'Read the settings again'], ['/hrms/access', 'Read it again']]) {
    await page.goto(path)
    const button = main(page).getByRole('button', { name })
    await expect(button).toBeEnabled()
    const end = `/api/v1${path}`
    let asked = 0
    const count = (r: { url(): string }) => { if (new URL(r.url()).pathname === end) asked += 1 }
    page.on('request', count)
    await button.dblclick()
    await page.waitForTimeout(800)
    page.off('request', count)
    expect(asked, `${name}: a double press is one audited look`).toBe(1)
    await expect(button).toBeEnabled()
    // By keyboard: the press is answered and focus is still on the button afterwards (it was switched off while the page read).
    await button.focus()
    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === end)
    await page.keyboard.press('Enter')
    await answered
    await expect(button, `${name}: focus comes back to the button`).toBeFocused()
  }
})

test('Policies: a panel opened by creating a policy gives the keyboard back to the page when it is closed, and a policy that cannot be opened is not said to be loading', async () => {
  const { page } = hr()
  const meta = ok(await call(hr(), 'GET', '/hrms/policies?limit=1'))
  await page.goto('/hrms/policies')
  await page.getByRole('button', { name: 'New policy' }).first().click()
  const form = page.getByRole('dialog', { name: 'New policy' })
  const name = `Focus check policy ${stamp()}`
  await form.getByLabel('Title').fill(name)
  await form.getByLabel('Category').selectOption({ label: meta.categories[0].label })
  await form.getByRole('button', { name: 'Create the policy' }).click()
  const sheet = page.getByRole('dialog', { name })
  await expect(sheet).toBeVisible()
  // The button that opened the panel is gone (it was the form's own): closing must not leave the keyboard on the page's top.
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(page).not.toHaveURL(/policy=/)
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName), 'focus is on a control, not lost to the page').not.toBe('BODY')
  await expect.poll(() => page.evaluate(() => (document.activeElement?.textContent || '').trim())).toContain('New policy')

  // An id that is well formed but is no policy of this company: the panel says it could not be opened, never that it is loading.
  expected = new Set([404])
  await page.goto('/hrms/policies?policy=000000000000000000000000')
  const missing = page.getByRole('dialog', { name: 'Policy', exact: true })
  await expect(missing.getByRole('alert')).toBeVisible()
  await expect(missing).toContainText('The policy could not be opened')
  await expect(missing).not.toContainText('Loading the policy')
  await expect(missing.getByRole('button', { name: 'Try again' })).toBeVisible()
  expected = new Set()
})

test('Policies: the settings overview writes a name in the middle of a sentence as the server spells it (ID card stays ID card)', async () => {
  const { page } = hr()
  const overview = ok(await call(hr(), 'GET', '/hrms/policies/settings')) as { sections: { key: string; values: { approvers?: { label: string }[]; usefulLifeYears?: { label: string }[] } }[] }
  const labels = [
    ...(overview.sections.find((s) => s.key === 'exit_notice')?.values.approvers || []).map((a) => ({ prefix: 'Approver of ', label: a.label })),
    ...(overview.sections.find((s) => s.key === 'assets')?.values.usefulLifeYears || []).map((a) => ({ prefix: 'Useful life: ', label: a.label })),
  ]
  expect(labels.length, 'the demo company has approvers and asset categories to spell').toBeGreaterThan(0)
  await page.goto('/hrms/policies/settings')
  await expect(page.getByRole('heading', { name: 'HR settings overview', level: 1 })).toBeVisible()
  for (const { prefix, label } of labels) {
    // Words that open with an ordinary capital drop it in the middle of the sentence; letters that are capitals on purpose (ID, SIM) keep them.
    const shown = /^[A-Z][a-z]/.test(label) ? label.charAt(0).toLowerCase() + label.slice(1) : label
    await expect(main(page).getByText(`${prefix}${shown}`, { exact: true }).first(), `${prefix}${label}`).toBeVisible()
  }
  const text = await main(page).innerText()
  expect(text, 'no acronym was turned into lower case').not.toMatch(/Approver of (id|sim|pc|it) /)
})

test('Help: HR asking how to write a policy is given the policies article, while a question about what a company policy says still goes to the company documents', async () => {
  const { page } = hr()
  await page.goto('/hrms/policies')
  await page.getByRole('button', { name: /help$/i }).click()
  const panel = page.getByRole('dialog', { name: /help/i })
  await expect(panel).toBeVisible()
  const log = panel.getByRole('log')
  const ask = async (question: string) => {
    await panel.getByLabel('Ask a question').fill(question)
    await panel.getByRole('button', { name: 'Send' }).click()
  }
  await ask('how do I write a policy')
  await expect(log.getByText('Write a policy, add versions and make it current')).toBeVisible()
  await expect(log).not.toContainText('None of the company’s documents answers that')
  await expect(log).not.toContainText('Company documents')
  // A question about what a policy of the company says is still a question for the company's documents.
  await ask('what is our leave policy')
  await expect(log.getByText('Company documents')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

// =====================================================================================================================
// The second review: what is kept, what is looked at twice, whose case is whose, and what is said
// =====================================================================================================================

/** How many entries the audit history holds for an action (the looks and the exports the server recorded), asked as the Super Admin. */
const recorded = async (action: string) => (await call(admin(), 'GET', `/hrms/audit?action=${action}&limit=1`)).meta.total as number
const DEFAULT_503 = JSON.stringify({ success: false, error: { code: 'AUDIT_UNAVAILABLE', message: 'It was not opened because the look could not be recorded. Try again.' } })

/** Invalidates every query of the page at once: what the assistant does after an action, a branch switch does, and deleting old data does. */
async function invalidateEverything(page: Page) {
  const found = await page.evaluate(() => {
    const root = document.getElementById('root') as (HTMLElement & Record<string, unknown>) | null
    const key = root && Object.keys(root).find((k) => k.startsWith('__reactContainer$'))
    if (!root || !key) return false
    const seen = new Set<unknown>()
    const stack: unknown[] = [root[key]]
    while (stack.length) {
      const f = stack.pop() as { memoizedProps?: { value?: { invalidateQueries?: () => void } }; child?: unknown; sibling?: unknown } | null
      if (!f || seen.has(f)) continue
      seen.add(f)
      const client = f.memoizedProps?.value
      if (client && typeof client.invalidateQueries === 'function') { client.invalidateQueries(); return true }
      stack.push(f.child, f.sibling)
    }
    return false
  })
  expect(found, 'the page has a query client to invalidate').toBe(true)
}

/** A confidential paper uploaded through the API: its id is what a version of a policy takes. */
async function uploadPaper(w: Who, name: string) {
  const r = await w.api.request.post('/api/v1/files', { headers: { authorization: `Bearer ${await bearer(w)}` }, multipart: { purpose: 'hr.policy', file: { name, mimeType: 'application/pdf', buffer: pdf(name) } } })
  expect(r.status(), await r.text()).toBe(201)
  return (await r.json()).data.id as string
}

test('Review: no answer of the reports, the policies, the settings overview or Roles & Permissions is kept by the browser, and a second look never asks "has it changed?"', async () => {
  const { page } = hr()
  const meta = ok(await call(hr(), 'GET', '/hrms/policies?limit=1'))
  const made = ok(await call(hr(), 'POST', '/hrms/policies', { title: `Cache check ${stamp()}`, category: meta.categories[0].key }), 201)
  const answers: { path: string; cacheControl: string | undefined }[] = []
  const asks: { path: string; conditional: boolean }[] = []
  const onRequest = async (r: { url(): string; method(): string; allHeaders(): Promise<Record<string, string>> }) => {
    const u = new URL(r.url())
    if (r.method() === 'GET' && /^\/api\/v1\/hrms\/(reports|policies|access)/.test(u.pathname)) asks.push({ path: u.pathname, conditional: Boolean((await r.allHeaders())['if-none-match']) })
  }
  const onResponse = (r: { url(): string; request(): { method(): string }; headers(): Record<string, string> }) => {
    const u = new URL(r.url())
    if (r.request().method() === 'GET' && /^\/api\/v1\/hrms\/(reports|policies|access)/.test(u.pathname)) answers.push({ path: u.pathname, cacheControl: r.headers()['cache-control'] })
  }
  page.on('request', onRequest)
  page.on('response', onResponse)
  try {
    // The settlements report (names and amounts), looked at three times; a policy, the settings overview and the holders of the lock, twice each.
    await page.goto('/hrms/reports?report=settlements')
    for (let i = 0; i < 3; i += 1) {
      await runButton(page).click()
      await expect(page.getByText(/rows? in this report/)).toBeVisible()
      await expect(runButton(page)).toBeEnabled()
    }
    for (let i = 0; i < 2; i += 1) {
      await page.goto(`/hrms/policies?policy=${made.id}`)
      await expect(page.getByRole('dialog', { name: made.title })).toBeVisible()
      await expect(page.getByRole('dialog', { name: made.title }).getByRole('button', { name: 'Edit details' })).toBeVisible()
      await page.goto('/hrms/policies/settings')
      await expect(page.getByRole('button', { name: 'Read the settings again' })).toBeVisible()
      await page.goto('/hrms/access')
      await expect(page.getByRole('button', { name: 'Read it again' })).toBeVisible()
    }
  } finally {
    page.off('request', onRequest)
    page.off('response', onResponse)
  }
  const paths = [...new Set(answers.map((a) => a.path))]
  expect(paths.length, 'the page read the catalogue, the list, a report, a policy, the settings and the holders').toBeGreaterThanOrEqual(5)
  for (const a of answers) expect(a.cacheControl, `${a.path}: a browser may keep what no-store is not said of (an ETag alone stores the body)`).toMatch(/no-store/)
  expect(asks.filter((a) => a.conditional).map((a) => a.path), 'no look asked the browser cache "has it changed?", so nothing was kept to ask about').toEqual([])
})

test('Review: a look the server records is made when the person asks and at no other time: not on focus, not on coming back online, not after an invalidation of every query, not again after a refusal', async () => {
  const { page } = hr()
  const meta = ok(await call(hr(), 'GET', '/hrms/policies?limit=1'))
  const made = ok(await call(hr(), 'POST', '/hrms/policies', { title: `Look check ${stamp()}`, category: meta.categories[0].key }), 201)
  const screens = [
    { name: 'the settlements report', action: 'hrms.report.view', path: /\/api\/v1\/hrms\/reports\/settlements\?/, open: async () => { await page.goto('/hrms/reports?report=settlements'); await runButton(page).click(); await expect(page.getByText(/rows? in this report/)).toBeVisible() } },
    { name: 'a policy', action: 'hrms.policy.view', path: new RegExp(`/api/v1/hrms/policies/${made.id}$`), open: async () => { await page.goto(`/hrms/policies?policy=${made.id}`); await expect(page.getByRole('dialog', { name: made.title }).getByRole('button', { name: 'Edit details' })).toBeVisible() } },
    { name: 'the settings overview', action: 'hrms.policy.view', path: /\/api\/v1\/hrms\/policies\/settings$/, open: async () => { await page.goto('/hrms/policies/settings'); await expect(page.getByRole('button', { name: 'Read the settings again' })).toBeVisible() } },
    { name: 'Roles & Permissions', action: 'hrms.access.view', path: /\/api\/v1\/hrms\/access$/, open: async () => { await page.goto('/hrms/access'); await expect(page.getByRole('button', { name: 'Read it again' })).toBeVisible() } },
  ]
  for (const s of screens) {
    const before = await recorded(s.action)
    let asked = 0
    const count = (r: { url(): string; method(): string }) => { if (r.method() === 'GET' && s.path.test(r.url())) asked += 1 }
    page.on('request', count)
    await s.open()
    await page.waitForTimeout(400)
    expect(asked, `${s.name}: opening it is one request`).toBe(1)
    expect((await recorded(s.action)) - before, `${s.name}: opening it is one recorded look`).toBe(1)
    // Switching to another window and back, the network going and coming back, and an invalidation of every query (the assistant, a branch switch).
    const other = await hr().ctx.newPage()
    await other.goto('about:blank')
    await other.bringToFront()
    await page.bringToFront()
    await page.evaluate(() => { window.dispatchEvent(new Event('blur')); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) })
    await hr().ctx.setOffline(true)
    await hr().ctx.setOffline(false)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await invalidateEverything(page)
    await page.waitForTimeout(1500)
    await other.close()
    page.off('request', count)
    expect(asked, `${s.name}: nothing but the person asks again`).toBe(1)
    expect((await recorded(s.action)) - before, `${s.name}: still one recorded look`).toBe(1)
  }

  // A refusal is not repeated by the page (the server may have recorded the look already): one request, the server's words, and Try again asks once.
  expected = new Set([503])
  const refusals = [
    { name: 'Roles & Permissions', path: /\/api\/v1\/hrms\/access$/, open: () => page.goto('/hrms/access') },
    { name: 'the settings overview', path: /\/api\/v1\/hrms\/policies\/settings$/, open: () => page.goto('/hrms/policies/settings') },
    { name: 'a policy', path: new RegExp(`/api/v1/hrms/policies/${made.id}$`), open: () => page.goto(`/hrms/policies?policy=${made.id}`) },
  ]
  for (const r of refusals) {
    await page.route(r.path, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: DEFAULT_503 }))
    let asked = 0
    const count = (q: { url(): string; method(): string }) => { if (q.method() === 'GET' && r.path.test(q.url())) asked += 1 }
    page.on('request', count)
    await r.open()
    const refused = page.getByRole('alert').filter({ hasText: 'the look could not be recorded' })
    await expect(refused).toBeVisible()
    await page.waitForTimeout(2600)
    expect(asked, `${r.name}: a refusal is asked for once, not retried by the page`).toBe(1)
    await page.unroute(r.path)
    await refused.getByRole('button', { name: 'Try again' }).click()
    await expect(refused).toHaveCount(0)
    page.off('request', count)
    expect(asked, `${r.name}: Try again is one more request`).toBe(2)
  }
  expected = new Set()
})

test('Review: an HR person who is leaving sees none of their own exit, clearance, settlement or held assets in any report or count, on screen or in the API', async ({ browser }) => {
  const roles = ok(await call(admin(), 'GET', '/roles')).roles as { id: string; key: string }[]
  const hrRole = roles.find((r) => r.key === 'hr')
  expect(hrRole, 'the HR role').toBeTruthy()
  const n = `${stamp()}${Math.floor(10 + Math.random() * 89)}`
  const name = `Leaving HR ${n}`
  const email = `h7.leaver.${n}@example.com`
  const made = await call(admin(), 'POST', '/users', { name, email, roleId: hrRole!.id, title: 'HR Executive', password: PASSWORD })
  // Without a free seat for another HR login the sample HR person is the one who leaves (nothing after this test uses their login).
  const me = made.status === 201
    ? { id: made.data.user.id as string, name, email }
    : await (async () => { const u = (ok(await call(admin(), 'GET', '/users')) as { id: string; name: string; email: string }[]).find((t) => t.email === 'hr@demo.local')!; return { id: u.id, name: u.name, email: u.email } })()
  const w = made.status === 201 ? await person(browser, email) : hr()
  try {
    const today = ok(await call(admin(), 'GET', '/hrms/exits?limit=1')).today as string
    const later = new Date(Date.parse(`${today}T00:00:00Z`) + 20 * 864e5).toISOString().slice(0, 10)
    const exit = ok(await call(admin(), 'POST', '/hrms/exits', { userId: me.id, receivedOn: today, resignationDate: today, proposedLastDay: later, reasonCategory: 'better_opportunity' }), 201)
    ok(await call(admin(), 'POST', `/hrms/exits/${exit.id}/review`, {}))
    ok(await call(admin(), 'POST', `/hrms/exits/${exit.id}/approve`, {}))
    ok(await call(admin(), 'POST', `/hrms/exits/${exit.id}/settlement`, {}), 201)
    const laptop = ok(await call(admin(), 'POST', '/hrms/assets', { category: 'laptop', brand: 'Leaver', model: `L${n}`, serial: `LV${n}` }), 201)
    ok(await call(admin(), 'POST', `/hrms/assets/${laptop.id}/assign`, { userId: me.id }), 201)

    // The API: every report that is about exits answers the leaver with one row fewer (and never their name or case number); the Super Admin still sees it.
    for (const key of ['resignations', 'exit_clearance', 'settlements', 'asset_damage']) {
      const all = await call(admin(), 'GET', `/hrms/reports/${key}?limit=100`)
      const mine = await call(w, 'GET', `/hrms/reports/${key}?limit=100`)
      expect(all.status).toBe(200)
      expect(mine.status).toBe(200)
      expect(JSON.stringify(all.data.rows), `${key}: the Super Admin's report holds the case`).toContain(me.name)
      expect(mine.meta.total, `${key}: one row fewer for the leaver`).toBe(all.meta.total - 1)
      const text = JSON.stringify([mine.data.rows, mine.data.totals])
      expect(text, `${key}: the leaver's name`).not.toContain(me.name)
      expect(text, `${key}: the leaver's case number`).not.toContain(exit.caseNo)
    }
    const counts = async (who: Who, path: string) => ok(await call(who, 'GET', path)).counts as Record<string, number>
    const exitsAll = await counts(admin(), '/hrms/exits?limit=1')
    const exitsMine = await counts(w, '/hrms/exits?limit=1')
    const setAll = await counts(admin(), '/hrms/settlements?limit=1')
    const setMine = await counts(w, '/hrms/settlements?limit=1')
    expect(exitsMine.open).toBe(exitsAll.open - 1)
    expect(setMine.all).toBe(setAll.all - 1)
    const overview = ok(await call(w, 'GET', '/hrms/overview'))
    expect(overview.exits.open, 'the overview counts the same cases as the list').toBe(exitsMine.open)
    expect(ok(await call(admin(), 'GET', '/hrms/overview')).exits.open).toBe(exitsAll.open)

    // The screens: the reports and the landing tiles show what the API gave the leaver, and nothing of their own case.
    const { page } = w
    for (const key of ['resignations', 'exit_clearance', 'settlements', 'asset_damage']) {
      const server = await call(w, 'GET', `/hrms/reports/${key}?page=1&limit=25`)
      await page.goto(`/hrms/reports?report=${key}`)
      await runButton(page).click()
      await expect(page.getByText(new RegExp(`^${server.meta.total} rows? in this report`))).toBeVisible()
      const shown = await main(page).innerText()
      expect(shown, `${key}: the leaver's name on screen`).not.toContain(me.name)
      expect(shown, `${key}: the leaver's case number on screen`).not.toContain(exit.caseNo)
    }
    await page.goto('/hrms')
    const exitsTile = page.getByRole('link', { name: 'Exit Management: open' })
    await expect(exitsTile.getByText('Open resignations', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(String(exitsMine.open))
    const settlementsTile = page.getByRole('link', { name: 'Full & Final Settlement: open' })
    await expect(settlementsTile.getByText('Drafts', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(String(setMine.draft))
    expect(await main(page).innerText(), 'the landing page never names the case').not.toContain(exit.caseNo)
    await shot(page, 'leaver-home')
  } finally {
    if (w !== hr()) {
      expect(w.problems, w.problems.join('\n')).toEqual([])
      await Promise.all([w.ctx.close(), w.api.close()])
    }
  }
})

test('Review: a title or a name that starts with = + - or @ is plain text on screen and a neutralised cell in the CSV, and markup in a title is text', async () => {
  const { page } = hr()
  const s = stamp()
  const formulas = [`=2+2 formula ${s}`, `+3+4 plus ${s}`, `-5+6 minus ${s}`, `@SUM(1,1) at ${s}`]
  for (const title of formulas) ok(await call(hr(), 'POST', '/hrms/announcements', { title, body: 'A plain notice for the formula check', category: 'company_news', publish: 'now' }), 201)
  const brand = `=HYPERLINK("http://example.invalid","x") ${s}`
  ok(await call(hr(), 'POST', '/hrms/assets', { category: 'laptop', brand, model: `@m${s}`, serial: `FS${s}` }), 201)
  const meta = ok(await call(hr(), 'GET', '/hrms/policies?limit=1'))
  const markup = `<img src=x onerror="window.__pwn=1"> <b>bold</b> ${s}`
  const policy = ok(await call(hr(), 'POST', '/hrms/policies', { title: markup, category: meta.categories[0].key, summary: '=1+1 summary' }), 201)

  const fileText = async (download: import('@playwright/test').Download) => (await (await import('node:fs/promises')).readFile((await download.path()) as string, 'utf8')).replace(/^\uFEFF/, '')

  await page.goto('/hrms/reports?report=announcements')
  await runButton(page).click()
  for (const title of formulas) await expect(regionOf(page).getByText(title, { exact: true }), `${title} on screen, as typed`).toBeVisible()
  const [ann] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()])
  const annText = await fileText(ann)
  for (const title of formulas) {
    const line = annText.split(/\r?\n/).find((l) => l.includes(title))
    expect(line, `${title} is in the file`).toBeTruthy()
    // A cell with a comma in it is quoted, and the apostrophe is inside the quotes.
    expect(line!.startsWith(`'${title}`) || line!.startsWith(`"'${title}`), `the first cell of the line is ${title} behind an apostrophe`).toBe(true)
  }
  expect(annText.split(/\r?\n/).filter((l) => /^"?[=+\-@]/.test(l)), 'no line of the file starts with a formula character').toEqual([])

  await page.goto('/hrms/reports?report=asset_inventory')
  await runButton(page).click()
  await expect(regionOf(page).getByText(`${brand} @m${s}`, { exact: true }), 'the asset name on screen, as typed').toBeVisible()
  const [inv] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()])
  const invText = await fileText(inv)
  expect(invText).toContain(`"'=HYPERLINK(""http://example.invalid"",""x"") ${s} @m${s}"`)
  expect(invText, 'no cell opens with =HYPERLINK').not.toMatch(/(^|,)"?=HYPERLINK/m)

  // The title of a policy with markup in it: text in the list and in the panel, never an element.
  await page.goto('/hrms/policies')
  await expect(main(page).getByText(markup, { exact: true }).first()).toBeVisible()
  await expect(main(page).locator('img')).toHaveCount(0)
  await page.goto(`/hrms/policies?policy=${policy.id}`)
  const sheet = page.getByRole('dialog', { name: markup })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('=1+1 summary', { exact: true })).toBeVisible()
  await expect(sheet.locator('img')).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { __pwn?: number }).__pwn), 'markup in a title did not run').toBeUndefined()
  expect(await page.title(), 'the tab does not carry the title of a policy').not.toContain('bold')
})

test('Review: the loser of a race on one policy is told in the server\'s words and is shown the policy as the server has it, and no success is claimed', async () => {
  const { page } = hr()
  const meta = ok(await call(hr(), 'GET', '/hrms/policies?limit=1'))
  const title = `Race policy ${stamp()}`
  const made = ok(await call(hr(), 'POST', '/hrms/policies', { title, category: meta.categories[0].key, version: { fileId: await uploadPaper(hr(), 'first.pdf') } }), 201)
  // Two people add the next version on the same revision at the same moment: one wins, one is told.
  const [fa, fb] = [await uploadPaper(hr(), 'a.pdf'), await uploadPaper(admin(), 'b.pdf')]
  expected = new Set([409])
  const [a, b] = await Promise.all([
    call(hr(), 'POST', `/hrms/policies/${made.id}/versions`, { fileId: fa, rev: made.rev }),
    call(admin(), 'POST', `/hrms/policies/${made.id}/versions`, { fileId: fb, rev: made.rev }),
  ])
  expect([a.status, b.status].sort(), 'one wins and one is refused').toEqual([201, 409])
  const lost = a.status === 409 ? a : b
  expect(ok(await call(hr(), 'GET', `/hrms/policies/${made.id}`)).versionCount).toBe(2)

  // The panel of the second person was opened before: their add is refused in the server's words, with no success and no extra version.
  const opened = ok(await call(hr(), 'GET', `/hrms/policies/${made.id}`))
  await page.goto(`/hrms/policies?policy=${made.id}`)
  const sheet = page.getByRole('dialog', { name: title })
  await expect(sheet.getByRole('tab', { name: 'Versions (2)' })).toBeVisible()
  await sheet.getByRole('button', { name: 'Add a version' }).click()
  const form = page.getByRole('dialog', { name: 'Add a version' })
  await form.locator('input[type=file]').setInputFiles({ name: 'late.pdf', mimeType: 'application/pdf', buffer: pdf('late') })
  await expect(form.getByText(/· uploaded/)).toBeVisible()
  ok(await call(admin(), 'POST', `/hrms/policies/${made.id}/versions`, { fileId: await uploadPaper(admin(), 'c.pdf'), rev: opened.rev }), 201)
  await form.getByRole('button', { name: 'Add the version' }).click()
  const alert = sheet.getByRole('alert').filter({ hasText: 'Your change was not made' })
  await expect(alert).toContainText(lost.error!.message!)
  const server = ok(await call(hr(), 'GET', `/hrms/policies/${made.id}`))
  expect(server.versionCount).toBe(3)
  expect(server.versions.map((v: { fileName: string }) => v.fileName), 'the late paper was not kept').not.toContain('late.pdf')
  await expect(sheet.getByRole('tab', { name: `Versions (${server.versionCount})` })).toBeVisible()
  await expect(page.getByText(/^Version \d+ was added$/), 'no success was claimed').toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Add a version' })).toHaveCount(0)

  // Someone else makes it current first: "Make current" is refused in the server's words and the panel shows the status the server holds.
  const stale = ok(await call(hr(), 'GET', `/hrms/policies/${made.id}`))
  await expect(sheet.getByRole('button', { name: 'Make current' })).toBeEnabled()
  ok(await call(admin(), 'POST', `/hrms/policies/${made.id}/status`, { to: 'current', rev: stale.rev }))
  await sheet.getByRole('button', { name: 'Make current' }).click()
  await page.getByRole('dialog', { name: 'Make this policy current?' }).getByRole('button', { name: 'Make it current' }).click()
  await expect(sheet.getByRole('alert').filter({ hasText: 'Your change was not made' })).toContainText('already current')
  await expect(page.getByText('The policy is now current'), 'no success was claimed').toHaveCount(0)
  await expect(sheet.getByRole('status').filter({ hasText: 'Current' })).toBeVisible()
  expected = new Set()
})
