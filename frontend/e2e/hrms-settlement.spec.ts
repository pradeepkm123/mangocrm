import type { APIRequestContext, Browser, BrowserContext, Locator, Page } from '@playwright/test'
import { test, expect as strict, signIn, PASSWORD } from './fixtures'
import { keepPagesMoving } from './keep-moving'

/**
 * Human Resources, phase H5: the full and final settlement of a leaver (docs/modules/hrms.md, "Phase H5").
 * Only HR (hr@demo.local) and the Super Admin (admin@demo.local) see any of it: the leaver has no page and is told nothing, and a manager, Finance, an
 * ordinary employee and a partner login see nothing and make no settlement request. The tests follow real settlements through their life:
 *   A  is started from the list, its lines read against the server's own, edited (an earning, a deduction, a changed figure, an asset recovery, a
 *      removal), recalculated after the company's settings changed, confirmed three times, approved by a second HR person and then by the Super Admin,
 *      given a draft statement, paid (a reference used before is refused), given the final statement, and has its Finance line retried;
 *   B  owes the company (a negative net) and is paid through the screen, the payment sent once however fast the button is pressed;
 *   E  owes the company too, then its deduction is changed until the net is nil, and it is paid the same way;
 *   D  is approved with a draft statement, then cancelled (the statement is revoked) and started again;
 *   HR3 is an HR person who is leaving: their own settlement is missing from every list and is "not found" by its link.
 * Figures are compared with money worked out here from the server's paise and with the server's own words: the page adds nothing up. Requests the
 * server refuses on purpose (a used reference, a stale step, a settlement that is not found) are listed in `expected`.
 *
 * The people who leave are made through the API for the run (a throwaway login each, never one of the demo logins); the company's own sample
 * employees are used when the plan has no free seat. The tests run in order and share their browsers (one sign-in per person: the sign-in limit is
 * 30 in 15 minutes). Set SHOTS to a folder to also take screenshots (desktop light and phone dark) at the key moments.
 */

/**
 * Answers from the server reach the page through a proxy of the test stack, and on a busy machine one now and then comes after five seconds (the server's own
 * log shows it answered in well under one): the default wait of five seconds is made fifteen. Where focus is, is not about the server: those checks keep
 * the five seconds, and the reduced spec hrms-settlement-focus.spec.ts repeats them. E2E_WAIT_MS sets the fifteen for a machine that is slower still (a stall of
 * ten seconds or more between the browser and the test stack was seen on a shared one).
 */
const expect = strict.configure({ timeout: Number(process.env.E2E_WAIT_MS) || 15_000 })

const stamp = () => String(Date.now() % 100000)
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`)
  x.setUTCDate(x.getUTCDate() + n)
  return x.toISOString().slice(0, 10)
}
/** A day as the pages show it (India time). */
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' })
const monthName = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' })
/** Money as the pages show it, from integer paise: Indian grouping, two decimals, a minus sign for a negative amount. */
const rupees = (p: number) => `${p < 0 ? '−' : ''}₹${(Math.abs(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
/** A sentence of the server's as the pages show it: its days and months in words and its "Rs." as the rupee sign. */
const plain = (t: string) => t
  .replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (m) => day(m))
  .replace(/\b(\d{4}-(?:0[1-9]|1[0-2]))\b/g, (m) => monthName(m))
  .replace(/\bRs\.\s?/g, '₹')

/** `api` signs in on its own (a separate browser context): a second sign-in in the page's own context would replace the page's session cookie. */
type Who = { ctx: BrowserContext; api: BrowserContext; page: Page; problems: string[]; email: string; reqs: string[] }
type Res = { status: number; data: any; error?: { code?: string; message?: string; details?: any }; meta?: any } // eslint-disable-line @typescript-eslint/no-explicit-any
type Person = { id: string; name: string; email: string; made: boolean }
type Ref = { id: string; no: string }
const who: Record<string, Who> = {}
/** Requests a test provokes on purpose (a used reference, a stale step, a settlement that is not found), by status. */
let expected = new Set<number>()
const notes: string[] = []

async function person(browser: Browser, email: string): Promise<Who> {
  const ctx = await browser.newContext()
  await keepPagesMoving(ctx)
  // The month-end backup reminder opens a dialog over an admin's page 2.5 s after it loads, in the first days of a month: "Remind me later".
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  const page = await ctx.newPage()
  const problems: string[] = []
  const reqs: string[] = []
  page.on('console', (m) => { if (m.type() === 'error' && !(expected.size && /status of (\d+)/.test(m.text()) && expected.has(Number(/status of (\d+)/.exec(m.text())?.[1])))) problems.push(`console: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', async (r) => {
    if (r.url().includes('/api/') && r.status() >= 400 && !expected.has(r.status())) problems.push(`http ${r.status()} ${r.request().method()} ${r.url()} ${(await r.text().catch(() => '')).slice(0, 240)} ${(r.request().postData() || '').slice(0, 240)}`)
  })
  page.on('request', (r) => { if (r.url().includes('/api/v1/hrms/settlements') || /\/hrms\/exits\/[a-f0-9]{24}\/settlement$/.test(r.url())) reqs.push(`${r.method()} ${new URL(r.url()).pathname}`) })
  await signIn(page, email)
  return { ctx, api: await browser.newContext(), page, problems, email, reqs }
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
async function call(w: Who, method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, body?: unknown): Promise<Res> {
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
const admin = () => who.admin
const hr = () => who.hr
/** The second HR person gives the HR approval (the Super Admin does when the plan had no seat for one). */
const approver = () => who.hr2 ?? who.admin

// ----- What the run works with -----
const T: Record<string, string> = {}
let LABEL: Record<string, string> = {}
let A: Person
let B: Person
let D: Person
let E: Person
let HR2: Person | null = null
let HR3: Person | null = null
const CASE: Record<string, Ref> = {}
const SET: Record<string, Ref> = {}
const REF: Record<string, string> = {}
const SERIAL = `SETL-${stamp()}`
const STEPS = ['attendanceSalary', 'incentivesClaims', 'benefitsDeductions']
const STEP_NAMES = ['Attendance and salary', 'Pending incentives and expense claims', 'Eligible benefits and deductions']
const DIRECTION: Record<string, string> = { to_employee: 'Payable to the employee', from_employee: 'Payable by the employee', nil: 'Nothing to pay either way' }
const FINANCE: Record<string, string> = { posted: 'Recorded in Finance', pending: 'Not in Finance yet', failed: 'Finance entry failed', billing_off: 'Billing is off', not_needed: 'Nothing for Finance' }
const ONE_BY_ONE = /^SET-\d{4}-\d{4}$/

/** The sidebar. */
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' })
/** The number above a label in a row of figures. */
const figure = (group: Locator, label: string) => group.getByText(label, { exact: true }).locator('xpath=preceding-sibling::b')
const sheetOf = (page: Page, title: string | RegExp) => page.getByRole('dialog', { name: title })
const ask = (page: Page, title: string | RegExp) => page.getByRole('alertdialog').or(page.getByRole('dialog', { name: title }))
const toast = (page: Page, text: string | RegExp) => page.locator('[data-sonner-toast]').filter({ hasText: text })
const small = new Set<string>()

/** Presses a button that opens a paper in a new tab, and waits for the tab to be sent to the file's link (a PDF is offered as a download, so the tab itself never finishes loading). */
async function openInTab(ctx: BrowserContext, press: () => Promise<void>) {
  const raw: string[] = []
  const on = (r: { url(): string }) => { if (/\/files\/[a-f0-9]{24}\/raw/.test(r.url())) raw.push(r.url()) }
  ctx.on('request', on)
  try {
    const [tab] = await Promise.all([ctx.waitForEvent('page'), press()])
    await expect.poll(() => raw.length, { timeout: 20_000 }).toBeGreaterThan(0)
    await tab.close()
  } finally {
    ctx.off('request', on)
  }
}

/** Controls of a phone-size screen that are smaller than 36 px (printed at the end; the ones of this phase are fixed). */
async function targets(page: Page, label: string) {
  const found = await page.evaluate(() => {
    const out: string[] = []
    const seen = new Set<Element>()
    document.querySelectorAll('[role=dialog] :is(button, a, select, input:not([type=hidden]):not([type=file]), textarea, [role=tab], [role=radio], [role=switch], [role=checkbox]), main :is(button, a, select, input:not([type=hidden]):not([type=file]), textarea, [role=tab], [role=radio], [role=switch], [role=checkbox])').forEach((el) => {
      if (seen.has(el)) return
      seen.add(el)
      if (el.getAttribute('role') === 'switch') return // the switch enlarges its own hit area
      const box = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.closest('label') || el : el
      const r = box.getBoundingClientRect()
      const st = getComputedStyle(el)
      if (!r.width || !r.height || st.visibility === 'hidden' || st.display === 'none' || el.closest('.sr-only') || el.closest('[aria-hidden=true]')) return
      if (r.height < 35.5) out.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}" ${Math.round(r.height)}px`)
    })
    return out
  })
  for (const f of found) small.add(`${label}: ${f}`)
}

/**
 * The words a person sees on a button, a link or a tab are part of its accessible name (so a voice-control user can say what they see). A control that
 * is drawn on the page and whose words are a label (not a whole card of the list on a phone, whose name is a summary) is checked.
 */
async function expectNamesHoldWords(root: Locator, label: string) {
  const bad = await root.evaluate((el) => Array.from(el.querySelectorAll<HTMLElement>('button[aria-label], a[aria-label], [role=tab][aria-label]'))
    .filter((b) => b.getClientRects().length > 0)
    .map((b) => ({ name: (b.getAttribute('aria-label') || '').toLowerCase().replace(/\s+/g, ' '), words: (b.innerText || '').replace(/\s+/g, ' ').trim().toLowerCase() }))
    .filter((b) => b.words && b.words.length <= 60 && !b.name.includes(b.words))
    .map((b) => `${b.words} | ${b.name}`))
  expect(bad, `${label}: the words on a control are part of its name`).toEqual([])
}

/** The contrast of an element's text against what it sits on (its own background and its ancestors' laid over the page's): 1 to 21. */
const contrastOf = (el: Locator) => el.evaluate((node) => {
  const parse = (c: string): number[] | null => {
    let m = /^rgba?\(([^)]+)\)$/.exec(c)
    if (m) { const v = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [v[0], v[1], v[2], v[3] ?? 1] }
    m = /^color\(srgb ([^)]+)\)$/.exec(c)
    if (m) { const v = m[1].split(/[ /]+/).filter(Boolean).map(Number); return [v[0] * 255, v[1] * 255, v[2] * 255, v[3] ?? 1] }
    return null
  }
  const lum = (c: number[]) => { const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]) }
  const layers: number[][] = []
  for (let e: Element | null = node; e; e = e.parentElement) {
    const bg = parse(getComputedStyle(e).backgroundColor)
    if (bg && bg[3] > 0) { layers.push(bg); if (bg[3] >= 0.99) break }
  }
  let base = (parse(getComputedStyle(document.body).backgroundColor) || [255, 255, 255, 1]).slice(0, 3)
  for (let i = layers.length - 1; i >= 0; i--) { const [r, g, b, a] = layers[i]; base = [r * a + base[0] * (1 - a), g * a + base[1] * (1 - a), b * a + base[2] * (1 - a)] }
  const fg = parse(getComputedStyle(node).color) || [0, 0, 0, 1]
  const mix = [fg[0] * fg[3] + base[0] * (1 - fg[3]), fg[1] * fg[3] + base[1] * (1 - fg[3]), fg[2] * fg[3] + base[2] * (1 - fg[3])]
  const a = lum(mix); const b = lum(base)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
})

/** Screenshots of the screen as it is: desktop light, then phone dark (also checks the page does not scroll sideways at 390 px). */
async function shot(page: Page, name: string, { scroll = false, at = '' }: { scroll?: boolean; at?: string } = {}) {
  const dir = process.env.SHOTS
  const sideways = async (label: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth), `${label}: the page scrolls sideways at 390 px`).toBeLessThanOrEqual(390)
  const down = () => page.evaluate(() => document.querySelectorAll('[role=dialog] .overflow-y-auto').forEach((e) => { e.scrollTop = e.scrollHeight }))
  const up = () => page.evaluate(() => { window.scrollTo(0, 0); document.querySelectorAll('[role=dialog] .overflow-y-auto').forEach((e) => { e.scrollTop = 0 }) })
  /** A block of the screen (by its selector) brought to the top of the view. */
  const look = async (suffix: string) => {
    if (!at) return
    await page.evaluate((sel) => document.querySelector(sel)?.scrollIntoView({ block: 'start' }), at)
    await page.waitForTimeout(200)
    await page.screenshot({ path: `${dir}/${name}-${suffix}-at.png` })
    await up()
  }
  if (!dir) {
    await page.setViewportSize({ width: 390, height: 844 })
    // A dialog grows in as it opens: measured too early, a 36 px control reads as 35.
    if (await page.locator('[role=dialog]').count()) await page.waitForTimeout(400)
    await sideways(name)
    await targets(page, name)
    await page.setViewportSize({ width: 1440, height: 900 })
    return
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${dir}/${name}-desktop-light.png` })
  await look('desktop-light')
  if (scroll) { await down(); await page.waitForTimeout(150); await page.screenshot({ path: `${dir}/${name}-desktop-light-end.png` }); await up() }
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${dir}/${name}-phone-dark.png` })
  await look('phone-dark')
  if (scroll) { await down(); await page.waitForTimeout(150); await page.screenshot({ path: `${dir}/${name}-phone-dark-end.png` }); await up() }
  await sideways(name)
  await targets(page, name)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1440, height: 900 })
}

// ----- People -----
async function newUser(label: string, roleKey: string, title: string): Promise<Person | null> {
  const roles = ok(await call(admin(), 'GET', '/roles')).roles as { id: string; key: string }[]
  const role = roles.find((r) => r.key === roleKey)
  if (!role) return null
  const n = `${stamp()}${Math.floor(10 + Math.random() * 89)}`
  const name = `${label} ${n}`
  const email = `settle.e2e.${n}@example.com`
  const r = await call(admin(), 'POST', '/users', { name, email, roleId: role.id, title, password: PASSWORD })
  if (r.status !== 201) {
    notes.push(`Could not make ${name} (${r.status}: ${r.error?.message}); a sample employee is used instead`)
    return null
  }
  return { id: r.data.user.id, name, email, made: true }
}
async function sample(name: string): Promise<Person> {
  const r = ok(await call(admin(), 'GET', `/hrms/employees?q=${encodeURIComponent(name)}&status=active&limit=10`)).items as { id: string; name: string }[]
  const e = r.find((x) => x.name === name)
  expect(e, `the sample employee ${name}`).toBeTruthy()
  return { id: e!.id, name, email: '', made: false }
}
/** A monthly salary and a join date a long time ago, so that the final salary and the leave balance have something to work on. */
const setPay = async (p: Person) => ok(await call(admin(), 'PUT', `/payroll/employees/${p.id}`, {
  joinDate: addDays(T.today, -400),
  salary: { mode: 'monthly', monthly: 24000, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' },
  rules: { freeLeaveDays: 1, freePermissions: 2, overtimePerHour: 0 },
}))
/** A resignation approved by the Super Admin with the last working day today (a settlement is only ready once the day has come). */
async function approvedCase(p: Person): Promise<Ref> {
  const c = ok(await call(admin(), 'POST', '/hrms/exits', { userId: p.id, resignationDate: addDays(T.today, -2), proposedLastDay: T.today, reasonCategory: 'better_opportunity' }), 201)
  ok(await call(admin(), 'POST', `/hrms/exits/${c.id}/review`, {}))
  ok(await call(admin(), 'POST', `/hrms/exits/${c.id}/approve`, { confirmedLastDay: T.today }))
  return { id: c.id, no: c.caseNo }
}

// ----- The settlement through the API -----
const settle = async (w: Who, id: string) => ok(await call(w, 'GET', `/hrms/settlements/${id}`))
const startApi = async (w: Who, caseRef: Ref): Promise<Ref & { s: any }> => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const s = ok(await call(w, 'POST', `/hrms/exits/${caseRef.id}/settlement`, {}), 201)
  return { id: s.id, no: s.settlementNo, s }
}
const opsApi = async (w: Who, id: string, ops: unknown[]) => {
  const s = await settle(w, id)
  return ok(await call(w, 'PUT', `/hrms/settlements/${id}/lines`, { version: s.version, ops }))
}
/** A line an earlier month's payroll did not pay has to be confirmed by a person: by the API here, with a reason. */
async function unconfirmed(w: Who, id: string, except = 0) {
  const s = await settle(w, id)
  const open = s.lines.filter((l: any) => l.needsConfirmation && !l.override) // eslint-disable-line @typescript-eslint/no-explicit-any
  const ops = open.slice(except).map((l: any) => ({ op: 'override', key: l.key, amount: 0, reason: 'Paid another way, checked with Finance' })) // eslint-disable-line @typescript-eslint/no-explicit-any
  if (ops.length) await opsApi(w, id, ops)
  return open.length
}
const confirmApi = async (w: Who, id: string) => {
  const s = await settle(w, id)
  for (const step of STEPS) ok(await call(w, 'POST', `/hrms/settlements/${id}/verify`, { step, version: s.version }))
}
const approveApi = async (w: Who, id: string) => ok(await call(w, 'POST', `/hrms/settlements/${id}/approve`, { version: (await settle(w, id)).version }))
const counts = async () => ok(await call(hr(), 'GET', '/hrms/settlements?limit=1')).counts as Record<string, number>
const sumOf = (s: any, side: string) => s.lines.filter((l: any) => l.side === side && !l.info).reduce((a: number, l: any) => a + l.amountPaise, 0) // eslint-disable-line @typescript-eslint/no-explicit-any

// ----- The panel -----
async function openPanel(page: Page, r: Ref) {
  await page.goto(`/hrms/settlements?settlement=${r.id}`)
  const sheet = sheetOf(page, r.no)
  // A busy machine (other programs running beside this one) can make a first read slow: wait for it rather than fail on the clock.
  await expect(sheet).toBeVisible({ timeout: 45_000 })
  await expect(sheet.getByRole('heading', { name: 'Totals' })).toBeVisible({ timeout: 30_000 })
  return sheet
}
/** The totals as the server has them, shown as the server has them; the server's totals are also the sum of its lines, worked out here. */
async function expectTotals(sheet: Locator, s: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const e = sumOf(s, 'earning')
  const d = sumOf(s, 'deduction')
  expect(s.totals.earningsPaise, 'the server sums the earnings').toBe(e)
  expect(s.totals.deductionsPaise, 'the server sums the deductions').toBe(d)
  expect(s.totals.netPaise, 'the server works out the net').toBe(e - d)
  const dl = sheet.locator('dl[aria-label="Totals of the settlement"]')
  const val = (label: string) => dl.getByText(label, { exact: true }).locator('xpath=following-sibling::dd').first()
  await expect(val('Total earnings')).toHaveText(rupees(s.totals.earningsPaise))
  await expect(val('Total deductions')).toHaveText(rupees(s.totals.deductionsPaise))
  await expect(val('Net payable')).toHaveText(rupees(s.totals.netPaise))
  await expect(dl.getByText(DIRECTION[s.totals.direction], { exact: true })).toBeVisible()
}
const lineOf = (sheet: Locator, key: string) => sheet.locator(`[data-line="${key}"]`)
const lineNamed = (sheet: Locator, label: string) => sheet.locator('[data-line]').filter({ hasText: label })
/** Confirms one of the three parts through the screen. */
async function confirmStep(page: Page, sheet: Locator, i: number, note?: string, picture = '') {
  await sheet.getByRole('button', { name: `Confirm ${STEP_NAMES[i]}` }).click()
  const dlg = sheetOf(page, `Confirm: ${STEP_NAMES[i]}`)
  if (note) await dlg.getByLabel('Note (optional)').fill(note)
  if (picture) await shot(page, picture)
  await dlg.getByRole('button', { name: 'Confirm it' }).click()
  await expect(dlg).toBeHidden()
}
const reads = (page: Page, id: string) => {
  const seen: string[] = []
  page.on('request', (r) => { if (r.method() === 'GET' && new RegExp(`/hrms/settlements/${id}(\\?|$)`).test(r.url())) seen.push(r.url()) })
  return seen
}
const settlementUrl = (id: string) => new RegExp(`/api/v1/hrms/settlements/${id}(\\?.*)?$`)
const sub = (id: string, tail: string) => new RegExp(`/api/v1/hrms/settlements/${id}/${tail}(\\?.*)?$`)
const refusal = (status: number, code: string, message: string, details: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code, message, details } }) })

test.describe.configure({ mode: 'serial', timeout: 240_000 })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(480_000)
  who.hr = await person(browser, 'hr@demo.local')
  who.admin = await person(browser, 'admin@demo.local')
  const meta = ok(await call(admin(), 'GET', '/hrms/settlements?limit=1'))
  T.today = meta.today
  LABEL = Object.fromEntries((meta.statuses as { key: string; label: string }[]).map((s) => [s.key, s.label]))
  expect(T.today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  A = (await newUser('Leaver Alpha', 'sales_executive', 'Sales Executive')) ?? (await sample('Senthil Kumar'))
  B = (await newUser('Leaver Bravo', 'sales_executive', 'Sales Executive')) ?? (await sample('Bala Murugan'))
  D = (await newUser('Leaver Delta', 'sales_executive', 'Sales Executive')) ?? (await sample('Vignesh Ravi'))
  E = (await newUser('Leaver Echo', 'sales_executive', 'Sales Executive')) ?? (await sample('Ganesh Pandian'))
  HR2 = await newUser('Second HR', 'hr', 'HR Executive')
  HR3 = await newUser('Third HR', 'hr', 'HR Executive')
  if (HR2) who.hr2 = await person(browser, HR2.email)
  for (const p of [A, B, D, E]) await setPay(p)
  // The company lists a yearly allowance for one paid leave type, so that leave encashment has a balance to work on.
  const att = ok(await call(admin(), 'GET', '/attendance/settings')) as { leaveTypes: { name: string; paid: boolean; perYear?: number | null }[] }
  if (!att.leaveTypes.some((t) => t.paid && (t.perYear ?? 0) > 0)) {
    const types = att.leaveTypes.map((t) => (t.paid && /earned/i.test(t.name) ? { ...t, perYear: 15 } : t))
    if (!types.some((t) => t.paid && (t.perYear ?? 0) > 0)) types.push({ name: 'Earned Leave', paid: true, perYear: 15 })
    ok(await call(admin(), 'PUT', '/attendance/settings', { leaveTypes: types.map(({ name, paid, perYear }) => ({ name, paid, ...(perYear ? { perYear } : {}) })) }))
  }
  // A holds a laptop: an asset that was not returned is a line "for information", with no amount.
  const laptop = ok(await call(admin(), 'POST', '/hrms/assets', { category: 'laptop', brand: 'Dell', model: 'Latitude E2E', serial: SERIAL }), 201)
  ok(await call(admin(), 'POST', `/hrms/assets/${laptop.id}/assign`, { userId: A.id }), 201)
  for (const [k, p] of [['A', A], ['B', B], ['D', D], ['E', E]] as const) CASE[k] = await approvedCase(p)
  // B and E owe the company: a typed earning and a big deduction. B goes through every approval; E stays a draft.
  const big = { op: 'add', side: 'deduction', topic: 'other', label: 'Advance paid outside payroll', amount: 90000, reason: 'Approved by the finance head, recovered in full' }
  const bonus = { op: 'add', side: 'earning', topic: 'incentive', label: 'Quarter incentive', amount: 5000, reason: 'Approved by the sales head' }
  SET.B = await startApi(hr(), CASE.B)
  await opsApi(hr(), SET.B.id, [bonus, big])
  await unconfirmed(hr(), SET.B.id)
  await confirmApi(hr(), SET.B.id)
  ok(await call(approver(), 'POST', `/hrms/settlements/${SET.B.id}/hr-approve`, { version: (await settle(hr(), SET.B.id)).version }))
  await approveApi(admin(), SET.B.id)
  SET.E = await startApi(hr(), CASE.E)
  await opsApi(hr(), SET.E.id, [bonus, big])
  await unconfirmed(hr(), SET.E.id)
  if (HR3) {
    CASE.HR3 = await approvedCase(HR3)
    SET.HR3 = await startApi(admin(), CASE.HR3)
    who.hr3 = await person(browser, HR3.email)
  }
})
test.afterAll(async () => {
  const bad = Object.entries(who).flatMap(([name, w]) => w.problems.map((p) => `${name}: ${p}`))
  await Promise.all(Object.values(who).flatMap((w) => [w.ctx.close(), w.api.close()]))
  if (notes.length) console.log(`Notes: ${notes.join(' | ')}`)
  if (small.size) console.log(`Controls under 36 px at 390 px:\n${[...small].join('\n')}`)
  expect(bad, bad.join('\n')).toEqual([])
})

// =====================================================================================================

test('the list: the menu item, the server\'s counts and words, the resignations that are ready; one press starts one settlement', async () => {
  const { page } = hr()
  const posts: string[] = []
  page.on('request', (r) => { if (r.method() === 'POST' && /\/hrms\/exits\/[a-f0-9]{24}\/settlement$/.test(r.url())) posts.push(r.url()) })
  await page.goto('/hrms/settlements')
  await expect(page.getByRole('heading', { name: 'Full & Final Settlement', level: 1 })).toBeVisible()
  await expect(menu(page).getByRole('group', { name: 'Exit Management' }).getByRole('link', { name: /^Full & Final Settlement/ })).toBeVisible()
  await expect(page.getByText('The employee has no page for their own settlement and is told nothing.')).toBeVisible()

  // Every count and every status word is the server's.
  const list = ok(await call(hr(), 'GET', '/hrms/settlements?limit=1'))
  const c = list.counts as Record<string, number>
  const fig = page.getByRole('group', { name: 'Settlement counts' })
  await expect(figure(fig, 'Drafts')).toHaveText(String(c.draft))
  await expect(figure(fig, 'Waiting for HR approval')).toHaveText(String(c.verified))
  await expect(figure(fig, 'Waiting for the Super Admin')).toHaveText(String(c.hr_approved))
  await expect(figure(fig, 'Waiting for payment')).toHaveText(String(c.approved))
  await expect(figure(fig, 'Paid')).toHaveText(String(c.paid))
  await expect(page.getByRole('tab', { name: `All (${c.all})`, exact: true })).toBeVisible()
  for (const s of list.statuses as { key: string; label: string }[]) await expect(page.getByRole('tab', { name: `${s.label} (${c[s.key]})`, exact: true })).toBeVisible()
  // The list carries no amount.
  await expect(page.getByRole('main')).not.toContainText('₹')
  await expect(page.getByRole('row').filter({ hasText: SET.B.no })).toContainText(LABEL.approved)

  // The approved resignations that have no settlement yet (B, E and the HR person have one).
  const ready = page.getByRole('list', { name: 'Approved resignations without a settlement' })
  await expect(ready.getByRole('button', { name: `Start the settlement of ${CASE.A.no}` })).toBeVisible()
  await expect(ready.getByRole('button', { name: `Start the settlement of ${CASE.D.no}` })).toBeVisible()
  await expect(ready.getByText(A.name)).toBeVisible()
  for (const k of ['B', 'E', 'HR3']) if (CASE[k]) await expect(ready.getByText(CASE[k].no)).toHaveCount(0)
  await shot(page, 'list', { at: '#hrms-settlements, ul[aria-label="Settlements"]' })
  await expectNamesHoldWords(page.getByRole('main'), 'the list')

  // Words narrow the list; nothing that matches says so, and the filters can be cleared.
  await page.getByLabel('Search the settlements').fill(SET.B.no)
  await expect(page.getByRole('row').filter({ hasText: SET.B.no })).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: SET.E.no })).toHaveCount(0)
  await page.getByLabel('Search the settlements').fill('zzqqxx')
  await expect(page.getByText('No settlement matches')).toBeVisible()
  await page.getByRole('button', { name: 'Clear the filters' }).click()
  await expect(page.getByLabel('Search the settlements')).toHaveValue('')
  await page.getByRole('tab', { name: new RegExp(`^${LABEL.approved} \\(`) }).click()
  await expect(page).toHaveURL(/status=approved/)
  await expect(page.getByRole('row').filter({ hasText: SET.B.no })).toBeVisible()
  await page.getByRole('tab', { name: /^All \(/ }).click()

  // One press (even a double press) starts one settlement, and it opens in its panel.
  await ready.getByRole('button', { name: `Start the settlement of ${CASE.A.no}` }).dblclick()
  const sheet = sheetOf(page, ONE_BY_ONE)
  // The toast stays on screen for a few seconds only, and the panel can take longer than that to show on a slow machine: the toast is read when it
  // comes, and compared with the number on the panel afterwards.
  const said = toast(page, /Started SET-\d{4}-\d{4}/)
  await expect(said).toBeVisible({ timeout: 30_000 })
  const toldAs = (await said.first().textContent()) || ''
  await expect(sheet).toBeVisible({ timeout: 20_000 })
  const no = /SET-\d{4}-\d{4}/.exec((await sheet.textContent()) || '')?.[0] || ''
  const id = new URL(page.url()).searchParams.get('settlement') || ''
  expect(id).toMatch(/^[a-f0-9]{24}$/)
  SET.A = { id, no }
  expect(posts, 'the start was sent once').toHaveLength(1)
  expect(toldAs, 'the toast names the settlement that the panel shows').toContain(`Started ${no}`)
  await sheet.getByRole('button', { name: 'Close' }).last().click()
  await expect(sheet).toBeHidden()
  await expect(page).not.toHaveURL(/settlement=/)
  // The panel was opened by the press on a card that has just gone, so focus goes to the chosen status tab, not to the top of the page.
  await expect(page.getByRole('tab', { selected: true })).toBeFocused({ timeout: 5000 })
  await expect(ready.getByText(CASE.A.no)).toHaveCount(0)
  await expect(page.getByRole('row').filter({ hasText: no })).toContainText(LABEL.draft)
  expect((await counts()).draft).toBe(c.draft + 1)
})

test('the panel of a new settlement: every line with its source and basis in words, the amounts and totals of the server, the asset line with no amount', async () => {
  const { page } = hr()
  const sheet = await openPanel(page, SET.A)
  const s = await settle(hr(), SET.A.id)
  expect(s.status).toBe('draft')
  await expect(sheet.getByText('Version 1 of the figures')).toBeVisible()
  await expect(sheet.getByText(s.statusLabel, { exact: true }).first()).toBeVisible()
  await expect(sheet.getByText(s.banner)).toBeVisible()

  for (const l of s.lines) {
    const li = lineOf(sheet, l.key)
    await expect(li, `the line ${l.key}`).toBeVisible()
    await expect(li).toContainText(plain(l.label))
    if (l.kind === 'system' && l.source) await expect(li).toContainText(plain(l.source))
    if (l.kind === 'system' && l.basis?.summary) await expect(li).toContainText(plain(String(l.basis.summary)))
    if (l.info) {
      await expect(li).toContainText('No amount')
      await expect(li).toContainText('For information')
      await expect(li, 'an asset line carries no amount').not.toContainText('₹')
    } else {
      await expect(li.locator('b.tabular-nums').first()).toHaveText(rupees(l.amountPaise))
    }
  }
  await expectTotals(sheet, s)
  // The laptop A holds is shown by its tag, for information only, and the page says that its value is never recovered.
  const asset = s.lines.filter((l: any) => l.info) // eslint-disable-line @typescript-eslint/no-explicit-any
  expect(asset.length, 'the laptop A holds').toBeGreaterThan(0)
  expect(asset[0].basis.tag).toBeTruthy()
  await expect(lineOf(sheet, asset[0].key)).toContainText(String(asset[0].basis.tag))
  await expect(sheet.getByText('The purchase value is never recovered automatically')).toBeVisible()
  await expect(lineOf(sheet, asset[0].key)).toContainText(s.catalog.assetNotice)
  SET.assetTag = { id: String(asset[0].basis.tag), no: '' }

  // What is missing before an approval is listed, in the server's words; nothing can be approved yet.
  const blocked = sheet.getByText('Approval is blocked until this is done').locator('xpath=..')
  await expect(blocked).toContainText(plain(s.readiness[0].text))
  await expect(sheet.getByRole('button', { name: /^Give the (HR|final) approval$/ })).toHaveCount(0)
  await expect(sheet.getByText('It comes after the three confirmations.')).toBeVisible()
  const items = sheet.getByRole('list', { name: 'The three confirmations' }).getByRole('listitem')
  await expect(items).toHaveCount(3)
  for (const n of STEP_NAMES) await expect(items.filter({ hasText: n })).toContainText('Not confirmed yet')
  await expect(sheet.getByRole('link', { name: `Open the resignation ${CASE.A.no}` })).toHaveAttribute('href', `/hrms/exits?exit=${CASE.A.id}`)
  await expect(sheet.getByRole('list', { name: 'History of the settlement' }).getByText('Started', { exact: true })).toBeVisible()
  await shot(page, 'panel-draft', { scroll: true, at: '#set-earnings' })
  await expectNamesHoldWords(sheet, 'the panel of a draft')
  // The words of the panel are readable in both themes: titles, labels and hints 4.5 to 1, the three totals (large) 3 to 1. The colour never carries
  // the meaning alone (the direction is written under the net).
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(300)
    const words: [string, Locator][] = [
      ['a section title', sheet.getByRole('heading', { level: 3, name: 'Earnings' })],
      ['a fact label', sheet.locator('dt').first()],
      ['the version', sheet.getByText('Version 1 of the figures')],
      ['a callout title', sheet.getByText('Calculated by MangoFlo, decided by people', { exact: true })],
      ['the recalculate hint', sheet.getByText(/^Recalculate takes the computed lines/)],
    ]
    for (const [what, el] of words) expect(await contrastOf(el.first()), `${what} (${scheme})`).toBeGreaterThanOrEqual(4.5)
    const dds = sheet.locator('dl[aria-label="Totals of the settlement"] dd')
    for (let i = 0; i < (await dds.count()); i++) expect(await contrastOf(dds.nth(i)), `a total (${scheme})`).toBeGreaterThanOrEqual(3)
  }
  await page.emulateMedia({ colorScheme: 'light' })

  // Escape closes the panel and the address goes back to the list.
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(page).not.toHaveURL(/settlement=/)
})

test('HR edits the lines: an earning, a deduction, a changed figure with its reason, an asset recovery that names the tag, a removal; a change clears the confirmations', async () => {
  const { page } = hr()
  const sheet = await openPanel(page, SET.A)
  const before = await settle(hr(), SET.A.id)

  // One confirmation, then a change to the lines: the confirmation is cleared, and the page says so.
  await confirmStep(page, sheet, 0, 'Checked against the register')
  await expect(sheet.getByRole('list', { name: 'The three confirmations' }).getByRole('listitem').filter({ hasText: STEP_NAMES[0] })).toContainText('Confirmed by')
  await expect(sheet.getByRole('list', { name: 'The three confirmations' }).getByRole('listitem').filter({ hasText: STEP_NAMES[0] })).toContainText('Note: Checked against the register')

  // An earning typed by HR: every field is asked for, and the reason is needed.
  const addEarning = sheet.getByRole('button', { name: 'Add an earning' })
  await addEarning.click()
  const add = sheetOf(page, 'Add an earning')
  await add.getByRole('button', { name: 'Add the line' }).click()
  for (const t of ['Choose what the line is for', 'Give the line a name', 'Enter an amount in rupees, for example 1500 or 1500.50', 'Give a reason (at least 5 letters)']) await expect(add.getByText(t)).toBeVisible()
  await shot(page, 'add-line-dialog')
  // Escape closes it and focus goes back to the button that opened it.
  await page.keyboard.press('Escape')
  await expect(add).toBeHidden()
  await expect(addEarning).toBeFocused({ timeout: 5000 })
  await addEarning.click()
  const name = `Quarter incentive ${stamp()}`
  await add.getByLabel('What is it for?').selectOption({ label: 'Pending incentives' })
  await add.getByLabel('Name of the line').fill(name)
  await add.getByLabel('Amount (₹)').fill('5000')
  await add.getByLabel('Why is this line there?').fill('abc')
  await add.getByRole('button', { name: 'Add the line' }).click()
  await expect(add.getByText('Give a reason (at least 5 letters)')).toBeVisible()
  await add.getByLabel('Why is this line there?').fill('Approved by the sales head for the last quarter')
  await add.getByRole('button', { name: 'Add the line' }).click()
  await expect(add).toBeHidden()
  await expect(toast(page, 'The confirmations and approvals were cleared.')).toBeVisible()
  const row = lineNamed(sheet, name)
  await expect(row).toContainText('Typed by HR')
  await expect(row).toContainText('Reason: Approved by the sales head for the last quarter')
  await expect(row.locator('b.tabular-nums').first()).toHaveText(rupees(500000))
  for (const n of STEP_NAMES) await expect(sheet.getByRole('list', { name: 'The three confirmations' }).getByRole('listitem').filter({ hasText: n })).toContainText('Not confirmed yet')
  let s = await settle(hr(), SET.A.id)
  expect(s.version).toBeGreaterThan(before.version)
  await expectTotals(sheet, s)

  // The computed final salary is changed by HR: the system's figure, HR's figure and the reason are all kept.
  const salary = s.lines.find((l: any) => l.key === 'final_salary') // eslint-disable-line @typescript-eslint/no-explicit-any
  const original = salary.amountPaise as number
  await lineOf(sheet, 'final_salary').getByRole('button', { name: /^Change the amount of / }).click()
  const over = sheetOf(page, 'Change the amount')
  await over.getByLabel('Amount (₹)').fill('1000')
  await over.getByRole('button', { name: 'Save the amount' }).click()
  await expect(over.getByText('Give a reason (at least 5 letters)')).toBeVisible()
  await over.getByLabel('Why is the figure changed?').fill('Half month agreed with the manager')
  await shot(page, 'change-amount-dialog')
  await over.getByRole('button', { name: 'Save the amount' }).click()
  await expect(over).toBeHidden()
  const changed = lineOf(sheet, 'final_salary')
  await expect(changed.locator('b.tabular-nums').first()).toHaveText(rupees(100000))
  await expect(changed).toContainText(`Changed by HR from ${rupees(original)} (what the records say). Reason: Half month agreed with the manager`)
  await expect(changed).toContainText(`was ${rupees(original)}`)
  s = await settle(hr(), SET.A.id)
  const now = s.lines.find((l: any) => l.key === 'final_salary') // eslint-disable-line @typescript-eslint/no-explicit-any
  expect(now.amountPaise).toBe(100000)
  expect(now.systemPaise).toBe(original)
  expect(now.override.reason).toBe('Half month agreed with the manager')
  await expectTotals(sheet, s)
  // Taking it back returns the records' figure.
  await expectNamesHoldWords(sheet, 'the panel with a changed line')
  await changed.getByRole('button', { name: /^Take it back: / }).click()
  await expect(lineOf(sheet, 'final_salary').locator('b.tabular-nums').first()).toHaveText(rupees(original))
  await expect(lineOf(sheet, 'final_salary')).not.toContainText('Changed by HR')
  s = await settle(hr(), SET.A.id)
  await expectTotals(sheet, s)

  // An asset recovery is an approved figure that names the asset tag: without the tag the server's words show beside the reason.
  const tag = SET.assetTag.id
  await sheet.getByRole('button', { name: 'Add an approved asset recovery' }).click()
  const rec = sheetOf(page, 'Add a deduction')
  await expect(rec.getByLabel('What is it for?')).toHaveValue('asset')
  await expect(rec.getByText(`Name the asset tag in the reason (${tag}).`)).toBeVisible()
  await rec.getByLabel('Name of the line').fill('Laptop screen repair')
  await rec.getByLabel('Amount (₹)').fill('1500')
  await rec.getByLabel('Why is this line there?').fill('Screen damaged beyond repair, approved by the IT head')
  expected = new Set([400, 422])
  try {
    const [refusedAdd] = await Promise.all([page.waitForResponse((r) => r.request().method() === 'PUT' && /\/lines$/.test(r.url())), rec.getByRole('button', { name: 'Add the line' }).click()])
    expect(refusedAdd.status()).toBe(400)
    // The server's words are read inside the dialog, and nothing was saved.
    await expect(rec.getByRole('alert')).toContainText(`Name the asset tag in the reason (${tag}): an asset recovery is an approved figure for one asset, never its purchase value.`)
    await expect(rec).toBeVisible()
  } finally {
    expected = new Set()
  }
  await rec.getByLabel('Why is this line there?').fill(`Screen of ${tag} damaged beyond repair, approved by the IT head`)
  await rec.getByRole('button', { name: 'Add the line' }).click()
  await expect(rec).toBeHidden()
  await expect(lineNamed(sheet, 'Laptop screen repair').locator('b.tabular-nums').first()).toHaveText(rupees(150000))
  // The information line itself stays without an amount, and cannot be changed into one.
  await expect(lineOf(sheet, s.lines.find((l: any) => l.info).key)).not.toContainText('₹') // eslint-disable-line @typescript-eslint/no-explicit-any
  await expect(lineOf(sheet, s.lines.find((l: any) => l.info).key).getByRole('button')).toHaveCount(0) // eslint-disable-line @typescript-eslint/no-explicit-any

  // A long name and reason without a space wrap inside the panel, and the phone still does not scroll sideways (checked by shot).
  await sheet.getByRole('button', { name: 'Add a deduction' }).click()
  const long = sheetOf(page, 'Add a deduction')
  const longName = `L${'n'.repeat(100)}`
  await long.getByLabel('What is it for?').selectOption({ label: 'Other permitted deductions' })
  await long.getByLabel('Name of the line').fill(longName)
  await long.getByLabel('Amount (₹)').fill('100.50')
  await long.getByLabel('Why is this line there?').fill(`R${'e'.repeat(250)}`)
  await long.getByRole('button', { name: 'Add the line' }).click()
  await expect(long).toBeHidden()
  await expect(lineNamed(sheet, longName).locator('b.tabular-nums').first()).toHaveText(rupees(10050))
  s = await settle(hr(), SET.A.id)
  await expectTotals(sheet, s)
  await shot(page, 'panel-edited', { scroll: true, at: '#set-earnings' })

  // A manual line can be changed (its reason too) and removed after a question; the history keeps what happened.
  await sheet.getByRole('button', { name: `Change the line ${name}` }).click()
  const chg = sheetOf(page, 'Change the line')
  await chg.getByRole('button', { name: 'Save the line' }).click()
  await expect(chg.getByText('Nothing has changed')).toBeVisible()
  await chg.getByLabel('Amount (₹)').fill('5500')
  await chg.getByRole('button', { name: 'Save the line' }).click()
  await expect(chg).toBeHidden()
  await expect(lineNamed(sheet, name).locator('b.tabular-nums').first()).toHaveText(rupees(550000))
  await sheet.getByRole('button', { name: `Remove the line ${longName}` }).click()
  const q = ask(page, 'Remove this line?')
  await expect(q).toContainText(longName)
  await q.getByRole('button', { name: 'Remove the line' }).click()
  // While the question is open (and for a moment as it closes) the panel is hidden from the page's accessibility tree, so "no such line" is true at once,
  // before the server has answered: a reading made 140 ms after the request was sent found the line still there on a loaded machine. So the test waits
  // for the server's own word first, and then for the page to show it.
  await expect(q).toBeHidden()
  await expect.poll(async () => (await settle(hr(), SET.A.id)).lines.some((l: any) => l.label === longName), { message: 'the server has removed the line' }).toBe(false) // eslint-disable-line @typescript-eslint/no-explicit-any
  await expect(lineNamed(sheet, longName)).toHaveCount(0)
  s = await settle(hr(), SET.A.id)
  expect(s.lines.some((l: any) => l.label === longName)).toBe(false) // eslint-disable-line @typescript-eslint/no-explicit-any
  await expectTotals(sheet, s)
  const history = sheet.getByRole('list', { name: 'History of the settlement' })
  await expect(history.getByText(`${longName}: removed (it was ${rupees(10050)})`)).toBeVisible()
  await expect(history.getByText(`${name}: ${rupees(500000)} to ${rupees(550000)}`)).toBeVisible()
  // The panel's own pieces are reachable by the keyboard: the buttons are real buttons with names.
  await expect(sheet.getByRole('button', { name: 'Recalculate' })).toBeEnabled()
  await sheet.getByRole('button', { name: 'Close' }).last().click()
})

test('an employee who owes the company (B): the net is negative and says so, the payment is asked for with a reference, and is sent once however fast it is pressed', async () => {
  // The person who prepared the figures does not record the payment: the button is off, with the reason written under it (the server refuses too).
  const mine = await openPanel(hr().page, SET.B)
  await expect(mine.getByRole('button', { name: 'Record the payment…' })).toBeDisabled()
  await expect(mine.getByText('You prepared these figures, so another HR person or the Super Admin records the payment.')).toBeVisible()
  expect((await settle(hr(), SET.B.id)).can.pay).toBe(false)
  expect([403, 409]).toContain((await call(hr(), 'POST', `/hrms/settlements/${SET.B.id}/payment`, { reference: `REF-NO-${stamp()}`, date: T.today, mode: 'bank', version: (await settle(hr(), SET.B.id)).version })).status)
  await shot(hr().page, 'payment-by-the-preparer', { at: '#set-payment' })
  await mine.getByRole('button', { name: 'Close' }).last().click()
  // The Super Admin records it.
  const { page } = admin()
  const posts: string[] = []
  page.on('request', (r) => { if (r.method() === 'POST' && /\/payment$/.test(r.url())) posts.push(r.url()) })
  const sheet = await openPanel(page, SET.B)
  let s = await settle(admin(), SET.B.id)
  expect(s.totals.netPaise).toBeLessThan(0)
  expect(s.totals.direction).toBe('from_employee')
  await expectTotals(sheet, s)
  await expect(sheet.getByText('The employee owes the company', { exact: true })).toBeVisible()
  await expect(sheet.getByText(plain(s.negativeNotice))).toBeVisible()
  await expect(sheet.getByText(s.statusLabel, { exact: true }).first()).toBeVisible()
  await shot(page, 'panel-negative', { scroll: true })
  // What to do next is said for the direction of the money: an employee who owes the company is not told to be paid.
  await expect(sheet.getByText('Approved. Nothing is paid to the employee: they owe the company, and any recovery is arranged outside MangoFlo. Record here, with a reference and a day, that the settlement is closed.')).toBeVisible()
  await expect(sheet.getByText('Nothing is paid to the employee, and MangoFlo collects nothing. Record the settlement as closed with a reference (a voucher or note number) and a day.')).toBeVisible()
  await expect(sheet).not.toContainText('Pay the employee')
  // The net that is owed is red and written ("Payable by the employee"); it is readable in both themes.
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(300)
    const net = sheet.locator('dl[aria-label="Totals of the settlement"]').getByText('Net payable', { exact: true }).locator('xpath=following-sibling::dd').first()
    expect(await contrastOf(net), `the net of an employee who owes (${scheme})`).toBeGreaterThanOrEqual(3)
  }
  await page.emulateMedia({ colorScheme: 'light' })

  const open = sheet.getByRole('button', { name: 'Record the payment…' })
  await expect(open).toBeEnabled()
  await open.click()
  const pay = sheetOf(page, 'Record the payment')
  await expect(pay.getByText('MangoFlo records the payment. It does not move money.')).toBeVisible()
  await expect(pay.getByText(`Net to record: ${rupees(s.totals.netPaise)}`)).toBeVisible()
  await expect(pay.getByText('The employee owes the company, so nothing is paid to them and MangoFlo collects nothing.')).toBeVisible()
  // Everything is asked for, even when nothing is paid.
  await pay.getByRole('button', { name: 'Record the payment' }).click()
  for (const t of ['Enter the payment reference: a transaction number, cheque number or voucher number', 'Choose the day the payment was made', 'Choose how it was paid']) await expect(pay.getByText(t)).toBeVisible()
  await shot(page, 'payment-dialog', { scroll: true })
  // A day before the last working day and a day in the future are refused before anything is sent.
  await pay.getByLabel('Payment reference').fill('abc')
  await pay.getByLabel('Payment day').fill(addDays(T.today, -1))
  await pay.getByRole('button', { name: 'Record the payment' }).click()
  await expect(pay.getByText(`The payment day cannot be before the last working day (${day(s.lastDay)})`)).toBeVisible()
  await pay.getByLabel('Payment day').fill(addDays(T.today, 1))
  await pay.getByRole('button', { name: 'Record the payment' }).click()
  await expect(pay.getByText('The payment day cannot be in the future: record it when it is made')).toBeVisible()
  expect(posts, 'nothing was sent').toHaveLength(0)
  // Cancel returns focus to the button that opened it.
  await pay.getByRole('button', { name: 'Cancel' }).click()
  await expect(pay).toBeHidden()
  await expect(open).toBeFocused({ timeout: 5000 })

  REF.B = `UTR-B-${stamp()}`
  await open.click()
  await pay.getByLabel('Payment reference').fill(REF.B)
  await pay.getByLabel('Payment day').fill(T.today)
  await pay.getByLabel('How was it recorded?').selectOption({ label: 'Bank transfer' })
  await pay.getByLabel('Note (optional)').fill('Recovered against the December advance')
  await pay.getByRole('button', { name: 'Record the payment' }).dblclick()
  await expect(pay).toBeHidden()
  expect(posts, 'the payment was sent once').toHaveLength(1)
  // Nothing is paid to an employee who owes the company: the toast says the record was closed, not that a payment was made.
  await expect(toast(page, `${SET.B.no} was closed. Nothing was paid to the employee.`)).toBeVisible()

  s = await settle(hr(), SET.B.id)
  expect(s.status).toBe('paid')
  const fin = s.payment.finance
  // The server's word for the status is "Paid", but the employee owes the company and nothing was paid: the top of the panel says it was closed, like the list.
  await expect(sheet.getByText('Closed, nothing paid', { exact: true }).first()).toBeVisible()
  await expect(sheet.getByText(s.statusLabel, { exact: true })).toHaveCount(0)
  await expect(sheet).toHaveAccessibleDescription(/ · Closed, nothing paid$/)
  const box = sheet.locator('section[aria-labelledby="set-payment"]')
  await expect(box).toContainText(REF.B)
  await expect(box).toContainText(day(T.today))
  await expect(box).toContainText('Bank transfer')
  await expect(box).toContainText(`${rupees(s.payment.netPaise)} (Payable by the employee)`)
  await expect(box).toContainText('Recovered against the December advance')
  await expect(box).toContainText('MangoFlo does not move money')
  // Nothing is collected from an employee who owes money, and Finance says so in its own words.
  expect(fin.state).toBe('not_needed')
  const finance = box.locator('[aria-label="Finance"]')
  await expect(finance).toContainText(FINANCE[fin.state])
  await expect(finance).toContainText(plain(fin.label))
  await expect(finance.getByRole('button')).toHaveCount(0)
  await expect(sheet.getByRole('button', { name: 'Record the payment…' })).toHaveCount(0)
  await expect(sheet.getByRole('button', { name: 'Add an earning' })).toHaveCount(0)
  await expect(sheet.getByRole('button', { name: 'Cancel the settlement…' })).toHaveCount(0)
  await expect(sheet.getByRole('button', { name: 'Make the final statement' })).toBeVisible()
  await shot(page, 'panel-paid-negative', { scroll: true, at: '#set-payment' })
  await sheet.getByRole('button', { name: 'Close' }).last().click()
  expect((await counts()).paid).toBeGreaterThan(0)
})

test('a net of nothing (E): the deduction is changed until the net is nil, and the record is closed with a reference like any other', async () => {
  const { page } = hr()
  const sheet = await openPanel(page, SET.E)
  let s = await settle(hr(), SET.E.id)
  expect(s.totals.direction).toBe('from_employee')
  await expect(sheet.getByText('The employee owes the company', { exact: true })).toBeVisible()
  await expectTotals(sheet, s)

  // The deduction is changed to the earnings, to the paise.
  const deduction = s.lines.find((l: any) => l.label === 'Advance paid outside payroll') // eslint-disable-line @typescript-eslint/no-explicit-any
  const others = sumOf(s, 'deduction') - deduction.amountPaise
  const target = s.totals.earningsPaise - others
  expect(target).toBeGreaterThan(0)
  await sheet.getByRole('button', { name: 'Change the line Advance paid outside payroll' }).click()
  const chg = sheetOf(page, 'Change the line')
  await chg.getByLabel('Amount (₹)').fill(String(target / 100))
  await chg.getByRole('button', { name: 'Save the line' }).click()
  await expect(chg).toBeHidden()
  s = await settle(hr(), SET.E.id)
  expect(s.totals.netPaise).toBe(0)
  expect(s.totals.direction).toBe('nil')
  await expectTotals(sheet, s)
  await expect(sheet.getByText('The net is nil')).toBeVisible()
  await expect(sheet.getByText('The employee owes the company', { exact: true })).toHaveCount(0)
  await shot(page, 'panel-nil', { scroll: true })
  await sheet.getByRole('button', { name: 'Close' }).last().click()

  // The confirmations and approvals are given, and the payment is recorded through the screen.
  await unconfirmed(hr(), SET.E.id)
  await confirmApi(hr(), SET.E.id)
  ok(await call(approver(), 'POST', `/hrms/settlements/${SET.E.id}/hr-approve`, { version: (await settle(hr(), SET.E.id)).version }))
  await approveApi(admin(), SET.E.id)
  const a = admin().page
  const again = await openPanel(a, SET.E)
  await expect(again.getByText('Approved. Nothing is paid to the employee: the net is nil. Record here, with a reference and a day, that the settlement is closed.')).toBeVisible()
  await expect(again).not.toContainText('Pay the employee')
  await again.getByRole('button', { name: 'Record the payment…' }).click()
  const pay = sheetOf(a, 'Record the payment')
  await expect(pay.getByText('The net is nil, so nothing is paid.')).toBeVisible()
  await expect(pay.getByText(/A reference and a day are still needed to close the record/)).toBeVisible()
  REF.E = `VCH-E-${stamp()}`
  await pay.getByLabel('Payment reference').fill(REF.E)
  await pay.getByLabel('Payment day').fill(T.today)
  await pay.getByLabel('How was it recorded?').selectOption({ label: 'Other' })
  await pay.getByRole('button', { name: 'Record the payment' }).click()
  await expect(pay).toBeHidden()
  s = await settle(hr(), SET.E.id)
  expect(s.status).toBe('paid')
  expect(s.payment.netPaise).toBe(0)
  expect(s.payment.finance.state).toBe('not_needed')
  const box = again.locator('section[aria-labelledby="set-payment"]')
  await expect(box).toContainText(`${rupees(0)} (Nothing to pay either way)`)
  await expect(box.locator('[aria-label="Finance"]')).toContainText(FINANCE.not_needed)
  await again.getByRole('button', { name: 'Close' }).last().click()
})

test('the settings: leave encashment is off until leave types are listed; the choices are saved; a recalculation brings the encashment line into an open settlement', async () => {
  const { page } = hr()
  await page.goto('/hrms/settlements')
  await page.getByRole('button', { name: 'Settings' }).click()
  const settings = sheetOf(page, 'Settlement settings')
  await expect(settings.getByText('These choices do not decide the law')).toBeVisible()
  await expect(settings.getByText('Leave encashment is off until you list leave types.')).toBeVisible()
  const now = ok(await call(hr(), 'GET', '/hrms/settlements/settings'))
  expect(now.encashableLeaveTypes).toEqual([])
  await expect(settings.getByRole('button', { name: 'Save the settings' })).toBeDisabled()
  // Unpaid leave is not offered; the paid types are.
  const paid = (now.leaveTypes as { name: string; paid: boolean; perYear: number | null }[]).filter((t) => t.paid && t.perYear)
  expect(paid.length, 'a paid leave type with a yearly allowance').toBeGreaterThan(0)
  for (const t of now.leaveTypes as { name: string; paid: boolean }[]) {
    if (t.paid) await expect(settings.getByRole('checkbox', { name: t.name })).toBeVisible()
    else await expect(settings.getByRole('checkbox', { name: t.name })).toHaveCount(0)
  }
  // A bad number is refused beside its box before anything is sent.
  await settings.getByLabel('Divide the monthly salary by (days)').fill('0')
  await settings.getByRole('button', { name: 'Save the settings' }).click()
  await expect(settings.getByText(/Use a whole number of days from 1 to 31/)).toBeVisible()
  await settings.getByLabel('Divide the monthly salary by (days)').fill('30')
  await settings.getByLabel('Most days that are paid out').fill('5')
  await settings.getByRole('checkbox', { name: paid[0].name }).check()
  await shot(page, 'settings', { scroll: true })
  await settings.getByRole('button', { name: 'Save the settings' }).click()
  await expect(settings).toBeHidden()
  await expect(toast(page, 'A settlement that is open changes only when it is recalculated.')).toBeVisible()
  const saved = ok(await call(hr(), 'GET', '/hrms/settlements/settings'))
  expect(saved.encashableLeaveTypes).toEqual([paid[0].name])
  expect(saved.dailyRateDays).toBe(30)
  expect(saved.encashCapDays).toBe(5)
  expect(saved.recoverShortNotice).toBe(false)

  // The open settlement did not change by itself; recalculating adds the encashment, computed from the balance, the daily rate and the cap.
  let s = await settle(hr(), SET.A.id)
  expect(s.lines.some((l: any) => l.topic === 'leave_encashment')).toBe(false) // eslint-disable-line @typescript-eslint/no-explicit-any
  const sheet = await openPanel(page, SET.A)
  // ... but the server sees that the figures no longer agree with the records, and says which (an approval would be blocked).
  const stale = sheet.getByText('The figures no longer agree with their sources', { exact: true }).locator('xpath=..')
  await expect(stale).toContainText('a new figure')
  await expect(stale).toContainText('Leave encashment')
  await shot(page, 'panel-stale-after-settings', { scroll: true })
  await stale.getByRole('button', { name: 'Recalculate' }).click()
  await expect(toast(page, /Recalculated/)).toBeVisible()
  await expect(sheet.getByText('The figures no longer agree with their sources', { exact: true })).toHaveCount(0)
  s = await settle(hr(), SET.A.id)
  const enc = s.lines.find((l: any) => l.topic === 'leave_encashment') // eslint-disable-line @typescript-eslint/no-explicit-any
  expect(enc, 'the leave encashment line').toBeTruthy()
  expect(enc.amountPaise).toBeGreaterThan(0)
  const li = lineOf(sheet, enc.key)
  await expect(li).toBeVisible()
  await expect(li.locator('b.tabular-nums').first()).toHaveText(rupees(enc.amountPaise))
  await expect(li).toContainText(plain(enc.source))
  if (enc.basis?.summary) await expect(li).toContainText(plain(String(enc.basis.summary)))
  // What HR typed stays through a recalculation, and the totals are the server's.
  expect(s.lines.filter((l: any) => l.kind === 'manual').length).toBeGreaterThanOrEqual(2) // eslint-disable-line @typescript-eslint/no-explicit-any
  await expectTotals(sheet, s)
  await expect(sheet.getByRole('list', { name: 'History of the settlement' }).getByText('Recalculated', { exact: true }).first()).toBeVisible()
  await sheet.getByRole('button', { name: 'Close' }).last().click()
})

test('A goes through the three confirmations, the HR approval (by another person) and the Super Admin\'s; a step the server refuses shows its words and the settlement is read again', async () => {
  const { page } = hr()
  // A line that payroll did not pay for an earlier month is confirmed by a person (by the screen for the first one, when there is one).
  const sheet = await openPanel(page, SET.A)
  let s = await settle(hr(), SET.A.id)
  const waiting = s.lines.filter((l: any) => l.needsConfirmation && !l.override) // eslint-disable-line @typescript-eslint/no-explicit-any
  if (waiting.length) {
    const first = waiting[0]
    await lineOf(sheet, first.key).getByRole('button', { name: /^Confirm the amount of / }).click()
    const dlg = sheetOf(page, 'Confirm the amount')
    await dlg.getByRole('button', { name: 'Confirm the amount' }).click()
    await expect(dlg.getByText('Enter an amount in rupees, for example 1500 or 1500.50')).toBeVisible()
    const suggest = dlg.getByRole('button', { name: /^Use the register’s / })
    if (await suggest.count()) await suggest.click()
    else await dlg.getByLabel('Amount (₹)').fill('0')
    await dlg.getByLabel('Why is this the amount?').fill('Paid in the earlier month, checked with Finance')
    await shot(page, 'confirm-amount-dialog')
    await dlg.getByRole('button', { name: 'Confirm the amount' }).click()
    await expect(dlg).toBeHidden()
    await expect(lineOf(sheet, first.key)).toContainText('Confirmed')
    await unconfirmed(hr(), SET.A.id)
  } else {
    notes.push('Payroll has no finalised run in this company, so no earlier month needed its amount confirmed')
  }
  s = await settle(hr(), SET.A.id)
  expect(s.readiness.filter((b: any) => b.code === 'unexplained')).toEqual([]) // eslint-disable-line @typescript-eslint/no-explicit-any

  // The three confirmations, one by one; the third makes it "verified" and the list says "3 of 3".
  await confirmStep(page, sheet, 0)
  await confirmStep(page, sheet, 1, 'Incentives and claims agree with the sales head\'s note', 'confirm-step-dialog')
  await expect(sheet.getByText(s.statusLabel, { exact: true }).first()).toBeVisible()
  await confirmStep(page, sheet, 2)
  await expect(toast(page, 'Confirmed: Eligible benefits and deductions.')).toBeVisible()
  s = await settle(hr(), SET.A.id)
  expect(s.status).toBe('verified')
  await expect(sheet.getByText(LABEL.verified, { exact: true }).first()).toBeVisible()
  await expect(sheet.getByText('Approval is blocked until this is done')).toHaveCount(0)
  await expect(sheet.getByRole('button', { name: /^Confirm / })).toHaveCount(0)
  // The person who prepared the figures cannot give the HR approval, and the page says why.
  const hrButton = sheet.getByRole('button', { name: 'Give the HR approval' })
  await expect(hrButton).toBeDisabled()
  await expect(sheet.getByText('You prepared these figures, so another HR person or the Super Admin gives the HR approval.')).toBeVisible()
  expect(s.can.hrApprove).toBe(false)
  const refused = await call(hr(), 'POST', `/hrms/settlements/${SET.A.id}/hr-approve`, { version: s.version })
  expect([403, 409]).toContain(refused.status)
  await shot(page, 'panel-verified', { scroll: true, at: '#set-verify' })
  await page.goto('/hrms/settlements')
  await expect(page.getByRole('row').filter({ hasText: SET.A.no })).toContainText('3 of 3')
  expect((await counts()).verified).toBeGreaterThan(0)

  // Another HR person is told in the app (the notification opens the settlement), and gives the HR approval after a question.
  const { page: other } = approver()
  const gets = reads(other, SET.A.id)
  if (who.hr2) {
    await other.goto('/hrms')
    await other.getByRole('button', { name: /^Notifications/ }).click()
    const item = other.getByRole('menuitem').filter({ hasText: 'A settlement needs your approval' }).filter({ hasText: SET.A.no }).first()
    await expect(item).toBeVisible()
    await expect(item).toContainText('✍️')
    await item.click()
    await expect(other).toHaveURL(new RegExp(`/hrms/settlements\\?settlement=${SET.A.id}$`))
  } else {
    await other.goto(`/hrms/settlements?settlement=${SET.A.id}`)
  }
  const mine = sheetOf(other, SET.A.no)
  await expect(mine).toBeVisible()
  await expect(mine.getByRole('heading', { name: 'Totals' })).toBeVisible()
  await expect(mine.getByRole('button', { name: 'Give the HR approval' })).toBeEnabled()
  // A step that the server finds not ready is refused with its words and blockers, and the panel reads the settlement again.
  const readsBefore = gets.length
  expected = new Set([409])
  await other.route(sub(SET.A.id, 'hr-approve'), (r) => r.fulfill(refusal(409, 'SETTLEMENT_NOT_READY', 'This settlement is not ready: Still to confirm: Attendance and salary', { blockers: [{ code: 'verification', text: 'Still to confirm: Attendance and salary', keys: ['attendanceSalary'] }] })))
  try {
    await mine.getByRole('button', { name: 'Give the HR approval' }).click()
    const q1 = ask(other, 'Give the HR approval?')
    await expect(q1).toContainText(`net ${rupees(s.totals.netPaise)} (${DIRECTION[s.totals.direction].toLowerCase()})`)
    await q1.getByRole('button', { name: 'Give the HR approval' }).click()
    const said = mine.getByText('That step was not done').locator('xpath=..')
    await expect(said).toContainText('This settlement is not ready: Still to confirm: Attendance and salary')
    await expect(said).toContainText('Still to confirm: Attendance and salary')
    await expect.poll(() => gets.length).toBeGreaterThan(readsBefore)
    await shot(other, 'step-refused', { at: '[role=dialog] [role=alert]' })
  } finally {
    await other.unroute(sub(SET.A.id, 'hr-approve'))
    expected = new Set()
  }
  await mine.getByRole('button', { name: 'Read it again' }).click()
  await expect(mine.getByText('That step was not done')).toHaveCount(0)
  // A fast double press on the button and again on the question's button is one approval, and the panel stays open (the second press of the
  // question's button used to land on the page behind it and close the panel).
  const sent = (w: Who, tail: string) => w.reqs.filter((r) => r === `POST /api/v1/hrms/settlements/${SET.A.id}/${tail}`).length
  const hrSent = sent(approver(), 'hr-approve')
  await mine.getByRole('button', { name: 'Give the HR approval' }).dblclick()
  const q2 = ask(other, 'Give the HR approval?')
  await expect(q2).toBeVisible()
  await shot(other, 'approve-question')
  await q2.getByRole('button', { name: 'Give the HR approval' }).dblclick()
  // The answer of the server is waited for as long as a busy machine needs (the reduced spec hrms-settlement-focus.spec.ts repeats this step and records where focus goes).
  await expect(toast(other, 'The HR approval was recorded. It now waits for the Super Admin.')).toBeVisible({ timeout: 30_000 })
  await expect(mine).toBeVisible()
  await expect(other).toHaveURL(new RegExp(`settlement=${SET.A.id}$`))
  expect(sent(approver(), 'hr-approve') - hrSent, 'the HR approval was sent once').toBe(1)
  // Focus is on a steady button of the panel, not on the top of the page, once the step is done.
  await expect(mine.getByRole('button', { name: /^Read again/ })).toBeFocused({ timeout: 5000 })
  s = await settle(hr(), SET.A.id)
  expect(s.status).toBe('hr_approved')
  await expect(mine.getByText(LABEL.hr_approved, { exact: true }).first()).toBeVisible()
  await expect(mine.getByText(/^Approved by .* on /).first()).toBeVisible()
  // Only the Super Admin gives the final approval.
  if (who.hr2) {
    await expect(mine.getByRole('button', { name: 'Give the final approval' })).toBeDisabled()
    await expect(mine.getByText('Only the Super Admin gives the final approval.', { exact: true })).toBeVisible()
    expect([403, 409]).toContain((await call(who.hr2, 'POST', `/hrms/settlements/${SET.A.id}/approve`, { version: s.version })).status)
  }

  // The Super Admin: a stale figure (mocked) is refused with the differences, then the approval goes through.
  const a = admin().page
  const adminSheet = await openPanel(a, SET.A)
  await expect(adminSheet.getByRole('button', { name: 'Give the final approval' })).toBeEnabled()
  expected = new Set([409])
  await a.route(sub(SET.A.id, 'approve'), (r) => r.fulfill(refusal(409, 'SETTLEMENT_STALE', 'The figures no longer agree with their sources. Recalculate, review the changes and confirm again.', { differences: [{ key: 'final_salary', label: 'Final salary for 2027-01', change: 'changed', storedPaise: 50000, nowPaise: 60000 }] })))
  try {
    await adminSheet.getByRole('button', { name: 'Give the final approval' }).click()
    await ask(a, 'Give the final approval?').getByRole('button', { name: 'Give the final approval' }).click()
    const said = adminSheet.getByText('That step was not done').locator('xpath=..')
    await expect(said).toContainText('The figures no longer agree with their sources.')
    await expect(said).toContainText(`Final salary for ${monthName('2027-01')}: was ${rupees(50000)}, now ${rupees(60000)}`)
    await expect(said.getByRole('button', { name: 'Recalculate' })).toBeVisible()
  } finally {
    await a.unroute(sub(SET.A.id, 'approve'))
    expected = new Set()
  }
  await adminSheet.getByRole('button', { name: 'Read it again' }).click()
  const saSent = sent(admin(), 'approve')
  await adminSheet.getByRole('button', { name: 'Give the final approval' }).dblclick()
  await expect(ask(a, 'Give the final approval?')).toBeVisible()
  await ask(a, 'Give the final approval?').getByRole('button', { name: 'Give the final approval' }).dblclick()
  await expect(toast(a, 'The Super Admin’s approval was recorded. The payment can be recorded now.')).toBeVisible({ timeout: 30_000 })
  await expect(adminSheet).toBeVisible()
  await expect(a).toHaveURL(new RegExp(`settlement=${SET.A.id}$`))
  expect(sent(admin(), 'approve') - saSent, 'the final approval was sent once').toBe(1)
  await expect(adminSheet.getByRole('button', { name: /^Read again/ })).toBeFocused({ timeout: 5000 })
  s = await settle(hr(), SET.A.id)
  expect(s.status).toBe('approved')
  await expect(adminSheet.getByText(LABEL.approved, { exact: true }).first()).toBeVisible()
  await expect(adminSheet.getByRole('button', { name: 'Record the payment…' })).toBeEnabled()
  expect(s.totals.direction).toBe('to_employee')
  await expect(adminSheet.getByText('Approved. Pay the employee outside MangoFlo, then record the payment here with its reference and day.')).toBeVisible()
  await shot(a, 'panel-approved', { scroll: true, at: '#set-approve' })
  // The person who gave the HR approval does not record the payment either.
  if (who.hr2) {
    await mine.getByRole('button', { name: 'Read again (each reading of the settlement is recorded)' }).click()
    await expect(mine.getByText('You gave the HR approval, so another HR person or the Super Admin records the payment.')).toBeVisible()
    await expect(mine.getByRole('button', { name: 'Record the payment…' })).toBeDisabled()
  }
  await adminSheet.getByRole('button', { name: 'Close' }).last().click()
})

test('the statement is made as a draft, opened only when asked; the payment refuses a reference used before; the final statement follows the payment', async () => {
  const { page, ctx } = admin()
  const opened: string[] = []
  page.on('request', (r) => { if (/\/statement\/open/.test(r.url())) opened.push(r.url()) })
  const posts: string[] = []
  page.on('request', (r) => { if (r.method() === 'POST' && /\/payment$/.test(r.url())) posts.push(r.url()) })
  const sheet = await openPanel(page, SET.A)
  const statement = sheet.locator('section[aria-labelledby="set-statement"]')
  await expect(statement).toContainText('No statement has been made yet.')
  await statement.getByRole('button', { name: 'Make the draft statement' }).click()
  // The statement is a PDF the server draws before it answers: waited for as long as a busy machine needs.
  await expect(statement.getByText('Draft: watermarked')).toBeVisible({ timeout: 30_000 })
  let s = await settle(hr(), SET.A.id)
  expect(s.statement.final).toBe(false)
  await expect(statement).toContainText(s.statement.referenceNo)
  await expect(statement.getByRole('link', { name: 'Employee Documents' })).toHaveAttribute('href', `/hrms/documents?doc=${s.statement.documentId}`)
  // The link to the paper is asked for only when the button is pressed, and it opens in a new tab.
  expect(opened).toHaveLength(0)
  await openInTab(ctx, () => statement.getByRole('button', { name: 'Open the statement' }).click())
  expect(opened).toHaveLength(1)
  expect(opened[0]).toContain('mode=view')
  // A browser that refuses the new tab is given the link on the page instead (a link, opened in a new tab by the person), which can be dismissed.
  await page.evaluate(() => { const w = window as unknown as { __open?: typeof window.open }; w.__open = window.open; window.open = () => null })
  try {
    await statement.getByRole('button', { name: 'Open the statement' }).click()
    const offered = sheet.getByRole('status').filter({ hasText: 'Your browser did not open a new tab' })
    await expect(offered).toBeVisible()
    const link = offered.getByRole('link', { name: 'Open the statement' })
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', /noreferrer/)
    expect(await link.getAttribute('href')).toMatch(/^(https?:)?\//)
    expect(opened, 'the link was asked for again, once').toHaveLength(2)
    await offered.getByRole('button', { name: 'Dismiss' }).click()
    await expect(offered).toHaveCount(0)
  } finally {
    await page.evaluate(() => { const w = window as unknown as { __open?: typeof window.open }; if (w.__open) window.open = w.__open })
  }
  await shot(page, 'panel-statement-draft', { scroll: true, at: '#set-payment' })

  // A payment reference that was used for another settlement is refused beside the field, in the server's words.
  await sheet.getByRole('button', { name: 'Record the payment…' }).click()
  const pay = sheetOf(page, 'Record the payment')
  await expect(pay.getByText(`Net to record: ${rupees(s.totals.netPaise)}`)).toBeVisible()
  await expect(pay.getByText(DIRECTION[s.totals.direction])).toBeVisible()
  await pay.getByLabel('Payment reference').fill(REF.B)
  await pay.getByLabel('Payment day').fill(T.today)
  await pay.getByLabel('How was it paid?').selectOption({ label: 'Bank transfer' })
  expected = new Set([409])
  try {
    await pay.getByRole('button', { name: 'Record the payment' }).click()
    await expect(pay.getByText(/payment reference is already used/i)).toBeVisible()
    await expect(pay).toBeVisible()
  } finally {
    expected = new Set()
  }
  await expect(sheet.getByText('That step was not done')).toHaveCount(0)
  REF.A = `UTR-A-${stamp()}`
  await pay.getByLabel('Payment reference').fill(REF.A)
  await pay.getByLabel('Payment reference').press('Enter')
  await expect(pay).toBeHidden()
  expect(posts.length, 'one refused, one taken').toBe(2)
  s = await settle(hr(), SET.A.id)
  expect(s.status).toBe('paid')
  expect(s.payment.netPaise).toBe(s.totals.netPaise)
  expect(s.totals.netPaise).toBeGreaterThan(0)
  const box = sheet.locator('section[aria-labelledby="set-payment"]')
  await expect(box).toContainText(REF.A)
  await expect(box).toContainText(`${rupees(s.payment.netPaise)} (Payable to the employee)`)
  await expect(sheet.getByText(LABEL.paid, { exact: true }).first()).toBeVisible()
  // Finance: the server's state and words.
  const fin = s.payment.finance
  await expect(box.locator('[aria-label="Finance"]')).toContainText(FINANCE[fin.state])
  await expect(box.locator('[aria-label="Finance"]')).toContainText(plain(fin.label))
  // The statement made before the payment is still the watermarked draft: the page asks for the final one.
  await expect(sheet.getByText('The payment is recorded, but this statement is still the watermarked draft. Make the final statement.')).toBeVisible()
  await statement.getByRole('button', { name: 'Make the final statement' }).click()
  await expect(statement.getByText('Final: clean copy')).toBeVisible({ timeout: 30_000 })
  s = await settle(hr(), SET.A.id)
  expect(s.statement.final).toBe(true)
  expect(s.statement.printsNetPaise).toBe(s.payment.netPaise)
  await shot(page, 'panel-paid', { scroll: true, at: '#set-payment' })

  // Finance failed to post (the answer is changed on the way, here): the page says so in the server's words and offers "Retry posting", once per press.
  const retries: string[] = []
  page.on('request', (r) => { if (r.method() === 'POST' && /\/finance$/.test(r.url())) retries.push(r.url()) })
  await page.route(settlementUrl(SET.A.id), async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const json = await res.json()
    json.data.payment.finance = { state: 'failed', label: 'The expense was not recorded: Finance could not be reached.', expenseId: null, reason: 'unreachable' }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  })
  try {
    await page.reload()
    const again = sheetOf(page, SET.A.no)
    await expect(again.getByRole('heading', { name: 'Totals' })).toBeVisible()
    const finance = again.locator('[aria-label="Finance"]')
    await expect(finance).toContainText(FINANCE.failed)
    await expect(finance).toContainText('The expense was not recorded: Finance could not be reached.')
    await shot(page, 'finance-failed', { at: '[aria-label="Finance"]' })
    await finance.getByRole('button', { name: 'Retry posting' }).dblclick()
    await expect(finance).toContainText(FINANCE[fin.state])
    expect(retries, 'the retry was sent once').toHaveLength(1)
  } finally {
    await page.unroute(settlementUrl(SET.A.id))
  }
})

test('D: an approved settlement with a draft statement is cancelled for a reason (the statement is revoked) and started again; the list offers the cancelled one', async () => {
  // D is prepared through the API: approved, with a draft statement.
  SET.D = await startApi(hr(), CASE.D)
  await unconfirmed(hr(), SET.D.id)
  await confirmApi(hr(), SET.D.id)
  ok(await call(approver(), 'POST', `/hrms/settlements/${SET.D.id}/hr-approve`, { version: (await settle(hr(), SET.D.id)).version }))
  await approveApi(admin(), SET.D.id)
  ok(await call(hr(), 'POST', `/hrms/settlements/${SET.D.id}/statement`, {}), 201)

  const { page } = hr()
  const sheet = await openPanel(page, SET.D)
  await expect(sheet.getByText('Draft: watermarked')).toBeVisible()
  await sheet.getByRole('button', { name: 'Cancel the settlement…' }).click()
  const cancel = sheetOf(page, 'Cancel this settlement?')
  await expect(cancel).toContainText('The statement filed in the employee’s documents is revoked.')
  await cancel.getByRole('button', { name: 'Cancel the settlement' }).click()
  await expect(cancel.getByText('Say why the settlement is cancelled (at least 5 letters)')).toBeVisible()
  await cancel.getByLabel('Why is it cancelled?').fill('no')
  await cancel.getByRole('button', { name: 'Cancel the settlement' }).click()
  await expect(cancel.getByText('Say why the settlement is cancelled (at least 5 letters)')).toBeVisible()
  await shot(page, 'cancel-dialog')
  // "Keep it" leaves everything as it was.
  await cancel.getByRole('button', { name: 'Keep it' }).click()
  await expect(cancel).toBeHidden()
  expect((await settle(hr(), SET.D.id)).status).toBe('approved')
  await sheet.getByRole('button', { name: 'Cancel the settlement…' }).click()
  await cancel.getByLabel('Why is it cancelled?').fill('The resignation was taken back by the employee in writing')
  await cancel.getByRole('button', { name: 'Cancel the settlement' }).click()
  await expect(cancel).toBeHidden()
  await expect(toast(page, `${SET.D.no} was cancelled.`)).toBeVisible()
  let s = await settle(hr(), SET.D.id)
  expect(s.status).toBe('cancelled')
  expect(s.statement.documentStatus).toBe('revoked')
  const note = sheet.getByText('This settlement was cancelled', { exact: true }).locator('xpath=..')
  await expect(note).toContainText('Reason: The resignation was taken back by the employee in writing')
  await expect(note).toContainText('The statement, if one was made, was revoked.')
  await expect(sheet.getByText('Revoked', { exact: true })).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Open the statement' })).toHaveCount(0)
  await expect(sheet.getByRole('button', { name: 'Record the payment…' })).toHaveCount(0)
  await expect(sheet.getByRole('button', { name: 'Add an earning' })).toHaveCount(0)
  await expect(sheet.getByRole('button', { name: 'Cancel the settlement…' })).toHaveCount(0)
  await shot(page, 'panel-cancelled', { scroll: true, at: '#set-statement' })
  await sheet.getByRole('button', { name: 'Close' }).last().click()

  // The list shows it as cancelled, and offers to start the settlement again from the resignation.
  await expect(page.getByRole('row').filter({ hasText: SET.D.no })).toContainText(LABEL.cancelled)
  const ready = page.getByRole('list', { name: 'Approved resignations without a settlement' })
  await expect(ready.getByRole('button', { name: `Start it again: ${CASE.D.no}` })).toBeVisible()
  await expect(ready).toContainText(`${SET.D.no} was cancelled`)
  await shot(page, 'list-cancelled', { at: '#hrms-settlements, ul[aria-label="Settlements"]' })

  // Started again from the panel of the cancelled one: a draft again, with its history kept.
  const back = await openPanel(page, SET.D)
  await back.getByRole('button', { name: 'Start it again' }).click()
  await expect(toast(page, `${SET.D.no} was started again.`)).toBeVisible()
  s = await settle(hr(), SET.D.id)
  expect(s.status).toBe('draft')
  await expect(back.getByText(LABEL.draft, { exact: true }).first()).toBeVisible()
  await expect(back.getByText('This settlement was cancelled', { exact: true })).toHaveCount(0)
  await expect(back.getByRole('list', { name: 'History of the settlement' }).getByText('Started again', { exact: true })).toBeVisible()
  await expect(back.getByRole('list', { name: 'History of the settlement' }).getByText('Cancelled', { exact: true })).toBeVisible()
  await expectTotals(back, s)
})

test('what the server finds about the figures is shown: warnings, figures that no longer agree with their sources (recalculate clears them)', async () => {
  const { page } = hr()
  await page.route(settlementUrl(SET.D.id), async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const json = await res.json()
    json.data.warnings = [{ code: 'advance_scheduled', text: 'A salary advance of Rs. 3,000.00 is still to be recovered in 2027-02.' }]
    json.data.freshness = { checkedAt: new Date().toISOString(), stale: true, differences: [{ key: 'final_salary', label: 'Final salary for 2027-01', change: 'changed', storedPaise: 50000, nowPaise: 60000 }] }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  })
  try {
    const sheet = await openPanel(page, SET.D)
    const warn = sheet.getByText('Look at this before you approve').locator('xpath=..')
    await expect(warn).toContainText('A salary advance of ₹3,000.00 is still to be recovered in February 2027.')
    const stale = sheet.getByText('The figures no longer agree with their sources', { exact: true }).locator('xpath=..')
    await expect(stale).toContainText(`Final salary for ${monthName('2027-01')}: was ${rupees(50000)}, now ${rupees(60000)}`)
    await expect(stale).toContainText('Nothing can be approved or paid until you recalculate and confirm again.')
    await expect(sheet.getByText('Approval is blocked until this is done').locator('xpath=..')).toContainText('The figures no longer agree with their sources: recalculate.')
    await shot(page, 'panel-stale', { scroll: true })
    // Recalculating answers with fresh figures, and the warning about the figures goes.
    await stale.getByRole('button', { name: 'Recalculate' }).click()
    await expect(toast(page, /Recalculated/)).toBeVisible()
    await expect(sheet.getByText('The figures no longer agree with their sources', { exact: true })).toHaveCount(0)
  } finally {
    await page.unroute(settlementUrl(SET.D.id))
  }
})

test('an HR person who is leaving cannot see their own settlement: missing from every list and not found by its link', async () => {
  test.skip(!who.hr3 || !SET.HR3, 'The plan has no free seat for a third HR login')
  const { page } = who.hr3
  const c = await counts()
  const theirs = await call(who.hr3, 'GET', '/hrms/settlements?limit=100')
  expect(theirs.data.counts.all).toBe(c.all - 1)
  expect((theirs.data.items as { id: string }[]).some((x) => x.id === SET.HR3.id)).toBe(false)
  expect(ok(await call(hr(), 'GET', `/hrms/settlements?q=${encodeURIComponent(SET.HR3.no)}`)).items).toHaveLength(1)
  expect(ok(await call(admin(), 'GET', `/hrms/settlements?q=${encodeURIComponent(SET.HR3.no)}`)).items).toHaveLength(1)
  expect(ok(await call(who.hr3, 'GET', `/hrms/settlements?q=${encodeURIComponent(SET.HR3.no)}`)).items).toHaveLength(0)

  await page.goto('/hrms/settlements')
  await expect(page.getByRole('heading', { name: 'Full & Final Settlement', level: 1 })).toBeVisible()
  await expect(page.getByRole('tab', { name: `All (${c.all - 1})`, exact: true })).toBeVisible()
  await page.getByLabel('Search the settlements').fill(SET.HR3.no)
  await expect(page.getByText('No settlement matches')).toBeVisible()
  await expect(page.getByText(SET.HR3.no)).toHaveCount(0)
  // Nor is their own resignation offered as ready.
  await expect(page.getByText(CASE.HR3.no)).toHaveCount(0)

  expected = new Set([404])
  try {
    await page.goto(`/hrms/settlements?settlement=${SET.HR3.id}`)
    const sheet = sheetOf(page, 'Settlement')
    await expect(sheet.getByText('Settlement not found')).toBeVisible()
    await expect(sheet.getByText('There is no such settlement. Check the link, or choose one from the list.')).toBeVisible()
    await expect(page.getByText(SET.HR3.no)).toHaveCount(0)
    await shot(page, 'settlement-not-found')
    expect((await call(who.hr3, 'GET', `/hrms/settlements/${SET.HR3.id}`)).status).toBe(404)
    expect((await call(who.hr3, 'POST', `/hrms/settlements/${SET.HR3.id}/recalculate`, {})).status).toBe(404)
  } finally {
    expected = new Set()
  }
})

test('the address bar: a bad id opens nothing and asks for nothing; an id that is not there is not found; a link to another settlement changes the panel', async () => {
  const { page, reqs } = hr()
  const before = reqs.length
  await page.goto('/hrms/settlements?settlement=not-an-id')
  await expect(page.getByRole('heading', { name: 'Full & Final Settlement', level: 1 })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(reqs.slice(before).filter((r) => /not-an-id/.test(r))).toEqual([])
  await page.goto('/hrms/settlements?settlement=..%2F..%2Fusers')
  // Wait for the page itself: "no dialog" is true at once on a page that has not loaded, and the next goto would then cut off the
  // sign-in refresh that this one is still making (a refresh rotates the cookie; one that is cut off leaves the old cookie and the login page).
  await expect(page.getByRole('heading', { name: 'Full & Final Settlement', level: 1 })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(reqs.slice(before).filter((r) => /users/.test(r))).toEqual([])

  expected = new Set([404])
  try {
    await page.goto('/hrms/settlements?settlement=507f1f77bcf86cd799439011')
    await expect(sheetOf(page, 'Settlement').getByText('Settlement not found')).toBeVisible()
  } finally {
    expected = new Set()
  }

  // A read that fails says so (it is not still "loading"), shows the server's words, and can be tried again.
  expected = new Set([500])
  let failed = 0
  await page.route(settlementUrl(SET.B.id), (r) => (r.request().method() === 'GET' && failed++ === 0 ? r.fulfill(refusal(500, 'SERVER_ERROR', 'The server could not read the settlement.', undefined)) : r.continue()))
  try {
    await page.goto(`/hrms/settlements?settlement=${SET.B.id}`)
    const broken = sheetOf(page, 'Settlement')
    await expect(broken.getByRole('alert')).toContainText('The server could not read the settlement.')
    await expect(broken).toHaveAccessibleDescription('It could not be read')
    await broken.getByRole('button', { name: 'Try again' }).click()
    await expect(sheetOf(page, SET.B.no).getByRole('heading', { name: 'Totals' })).toBeVisible()
    expect(failed, 'the read was made again once').toBe(2)
  } finally {
    await page.unroute(settlementUrl(SET.B.id))
    expected = new Set()
  }

  // A link to another settlement, followed while a panel is open, shows that settlement (its own state, none of the last one's).
  const sheet = await openPanel(page, SET.A)
  await expect(sheet.getByText(LABEL.paid, { exact: true }).first()).toBeVisible()
  await page.evaluate((id) => {
    window.history.pushState({}, '', `/hrms/settlements?settlement=${id}`)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, SET.B.id)
  const other = sheetOf(page, SET.B.no)
  await expect(other).toBeVisible()
  await expect(other.getByRole('heading', { name: 'Totals' })).toBeVisible()
  await expect(sheetOf(page, SET.A.no)).toHaveCount(0)
  await expectTotals(other, await settle(hr(), SET.B.id))
  await other.getByRole('button', { name: 'Close' }).last().click()
  await expect(page).not.toHaveURL(/settlement=/)
})

test('the HR landing page carries the Full & Final Settlement tile with the server\'s numbers; the help guide finds the settlement articles', async () => {
  const { page } = hr()
  await page.goto('/hrms')
  const tile = page.getByRole('link', { name: 'Full & Final Settlement: open' })
  await expect(tile).toBeVisible()
  const c = await counts()
  await expect(tile.getByText('Drafts', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(String(c.draft))
  await expect(tile.getByText('Waiting for HR approval', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(String(c.verified))
  await expect(tile.getByText('Waiting for the Super Admin', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(String(c.hr_approved))
  await expect(tile.getByText('Waiting for payment', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(String(c.approved))
  await expect(tile.getByText('Paid', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(String(c.paid))
  await shot(page, 'hr-home')
  await tile.click()
  await expect(page).toHaveURL(/\/hrms\/settlements$/)

  // The help guide answers questions about it with the right guide and a link to the page.
  await page.getByRole('button', { name: /help$/i }).click()
  const panel = page.getByRole('dialog', { name: /help/i })
  await panel.getByLabel('Ask a question').fill('how do i do the full and final settlement')
  await panel.getByRole('button', { name: 'Send' }).click()
  await expect(panel.getByRole('log')).toContainText('Work out and approve the full and final settlement of a leaver')
  await expect(panel.getByRole('link', { name: /go to full & final settlement/i })).toHaveAttribute('href', '/hrms/settlements')
  await panel.getByLabel('Ask a question').fill('leave encashment setting')
  await panel.getByLabel('Ask a question').press('Enter')
  await expect(panel.getByRole('log')).toContainText('Set the leave encashment, daily rate and notice recovery rules for settlements')
  await page.keyboard.press('Escape')
})

test('a manager, Finance, an ordinary employee and a partner login cannot open the page, see no menu item, and make no settlement request', async ({ browser }) => {
  for (const [email, label] of [['manager@demo.local', 'manager'], ['finance@demo.local', 'finance'], ['staff@demo.local', 'staff']] as const) {
    const w = await person(browser, email)
    who[label] = w
    await w.page.goto('/hrms/settlements')
    await expect(w.page.getByText('This page is for HR only'), `${label}`).toBeVisible()
    await w.page.goto(`/hrms/settlements?settlement=${SET.A.id}`)
    await expect(w.page.getByText('This page is for HR only')).toBeVisible()
    await expect(w.page.getByRole('dialog')).toHaveCount(0)
    await w.page.goto('/hrms')
    await expect(menu(w.page).getByRole('link', { name: /Full & Final Settlement/ })).toHaveCount(0)
    await expect(w.page.getByRole('link', { name: 'Full & Final Settlement: open' })).toHaveCount(0)
    expect(w.reqs, `${label} made settlement requests`).toEqual([])
    // The server refuses too.
    expected = new Set([403])
    try {
      expect((await call(w, 'GET', '/hrms/settlements')).status).toBe(403)
      expect((await call(w, 'GET', `/hrms/settlements/${SET.A.id}`)).status).toBe(403)
      expect((await call(w, 'GET', '/hrms/settlements/settings')).status).toBe(403)
      expect((await call(w, 'POST', `/hrms/exits/${CASE.A.id}/settlement`, {})).status).toBe(403)
    } finally {
      expected = new Set()
    }
  }
  // The help guide does not offer it to someone who cannot use it.
  const m = who.manager.page
  await m.getByRole('button', { name: /help$/i }).click()
  const panel = m.getByRole('dialog', { name: /help/i })
  await panel.getByLabel('Ask a question').fill('full and final settlement')
  await panel.getByLabel('Ask a question').press('Enter')
  await expect(panel.getByRole('log')).not.toContainText('Work out and approve the full and final settlement of a leaver')
  await m.keyboard.press('Escape')

  const vendor = await person(browser, 'vendor@demo.local')
  who.vendor = vendor
  await vendor.page.goto('/hrms/settlements')
  await expect(vendor.page).toHaveURL(/\/portal/)
  expect(vendor.reqs).toEqual([])
  expected = new Set([403])
  try {
    expect((await call(vendor, 'GET', '/hrms/settlements')).status).toBe(403)
  } finally {
    expected = new Set()
  }
})

test('every page and panel fits a phone: no sideways scroll, a card opens a panel, the settings open, in the dark theme', async () => {
  const { page } = hr()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  try {
    await page.goto('/hrms/settlements')
    await expect(page.getByRole('heading', { name: 'Full & Final Settlement', level: 1 })).toBeVisible()
    await expect(page.getByRole('list', { name: 'Settlements' })).toBeVisible()
    await page.waitForTimeout(700)
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the list scrolls sideways').toBeLessThanOrEqual(390)
    await targets(page, 'the list')
    // A card opens the panel of its settlement.
    await page.getByRole('button', { name: new RegExp(`^${SET.B.no},.*: open$`) }).click()
    const sheet = sheetOf(page, SET.B.no)
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('heading', { name: 'Totals' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await targets(page, 'panel of a paid settlement')
    await sheet.getByRole('button', { name: 'Close' }).last().click()
    await page.getByRole('button', { name: 'Settings' }).click()
    await expect(sheetOf(page, 'Settlement settings')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await targets(page, 'settings')
    await page.keyboard.press('Escape')
    // The panel of a draft with typed lines, and of a settlement in the middle of the approvals.
    const draft = await openPanel(page, SET.D)
    await targets(page, 'panel of a draft')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await draft.getByRole('button', { name: 'Close' }).last().click()
  } finally {
    await page.emulateMedia({ colorScheme: 'light' })
    await page.setViewportSize({ width: 1440, height: 900 })
  }
})

// =====================================================================================================
// A second, independent review: money, security, privacy and truthfulness.
// Each test makes its own leavers through the API, so it stands alone (run them with `-g "review 2"`). With REVIEW_SOFT=1 a failing test is
// reported on the console ("SOFT-FAIL ...") and the run goes on: that is how a deliberately broken screen is used to prove that these tests
// notice (they must fail there and pass on the real one).
// =====================================================================================================

const soft = process.env.REVIEW_SOFT === '1'
function review(name: string, body: (args: { browser: Browser }) => Promise<void>) {
  test(`review 2, ${name}`, async ({ browser }) => {
    expected = new Set()
    if (!soft) return body({ browser })
    try {
      await body({ browser })
      console.log(`SOFT-PASS ${name.split(':')[0]}`)
    } catch (e) {
      console.log(`SOFT-FAIL ${name.split(':')[0]}: ${String((e as Error).message).split('\n').filter((l) => l.trim()).slice(0, 8).join(' | ').slice(0, 700)}`)
    }
    expected = new Set()
  })
}

const INCENTIVE = { op: 'add', side: 'earning', topic: 'incentive', label: 'Quarter incentive', amount: 5000, reason: 'Approved by the sales head' }
const OWED = { op: 'add', side: 'deduction', topic: 'other', label: 'Advance paid outside payroll', amount: 90000, reason: 'Approved by the finance head, recovered in full' }
type Fx = Ref & { p: Person }
/** A new leaver whose settlement HR (the preparer) has started; null when the plan has no free seat for one more login. */
async function started(label: string, ops: unknown[] = []): Promise<Fx | null> {
  const p = await newUser(label, 'sales_executive', 'Sales Executive')
  if (!p) return null
  await setPay(p)
  const s = await startApi(hr(), await approvedCase(p))
  if (ops.length) await opsApi(hr(), s.id, ops)
  await unconfirmed(hr(), s.id)
  return { id: s.id, no: s.no, p }
}
/** Confirmed three times (by HR), and for 'approved' given the HR approval by `hrBy` and the Super Admin's approval. */
async function advanced(f: Fx, to: 'verified' | 'approved', hrBy: Who = approver()) {
  await confirmApi(hr(), f.id)
  if (to === 'approved') {
    ok(await call(hrBy, 'POST', `/hrms/settlements/${f.id}/hr-approve`, { version: (await settle(hr(), f.id)).version }))
    await approveApi(admin(), f.id)
  }
  return f
}
/** A leaver whose settlement is approved (HR approval by `hrBy`), or whose three confirmations are in; null when the plan has no free seat. */
const approvedFx = async (label: string, ops: unknown[] = [], hrBy?: Who) => { const f = await started(label, ops); return f ? advanced(f, 'approved', hrBy) : null }
const verifiedFx = async (label: string, ops: unknown[] = []) => { const f = await started(label, ops); return f ? advanced(f, 'verified') : null }
const payApi = async (w: Who, id: string, reference: string) => ok(await call(w, 'POST', `/hrms/settlements/${id}/payment`, { reference, date: T.today, mode: 'bank', version: (await settle(hr(), id)).version }))
async function fillPayment(pay: Locator, reference: string, mode = 'Bank transfer') {
  await pay.getByLabel('Payment reference').fill(reference)
  await pay.getByLabel('Payment day').fill(T.today)
  await pay.getByLabel(/^How was it (paid|recorded)\?$/).selectOption({ label: mode })
}
const NO_SEAT = 'The plan has no free seat for another login'

review('money: what is typed in rupees reaches the server as exact paise, odd amounts are shown as the server has them, a comma in the wrong place is not a figure', async () => {
  const f = await started('Review Money')
  test.skip(!f, NO_SEAT)
  const { page } = hr()
  const puts: { version: number; ops: { op: string; amount?: number }[] }[] = []
  const onPut = (r: { method(): string; url(): string; postData(): string | null }) => { if (r.method() === 'PUT' && /\/hrms\/settlements\/[a-f0-9]{24}\/lines$/.test(r.url())) puts.push(JSON.parse(r.postData() || '{}')) }
  const logged: string[] = []
  const onLog = (m: { text(): string }) => { logged.push(m.text()) }
  page.on('request', onPut)
  page.on('console', onLog)
  try {
    const sheet = await openPanel(page, f!)
    let version = (await settle(hr(), f!.id)).version
    const paise = (t: string) => { const [w, fr = ''] = t.replace(/[,\s]/g, '').split('.'); return Number(w) * 100 + Number(fr.padEnd(2, '0')) }
    let n = 0
    const fill = async (side: 'earning' | 'deduction', topic: string, text: string) => {
      const title = side === 'earning' ? 'Add an earning' : 'Add a deduction'
      await sheet.getByRole('button', { name: title }).click()
      const dlg = sheetOf(page, title)
      const name = `Odd amount ${++n}`
      await dlg.getByLabel('What is it for?').selectOption({ label: topic })
      await dlg.getByLabel('Name of the line').fill(name)
      await dlg.getByLabel('Amount (₹)').fill(text)
      await dlg.getByLabel('Why is this line there?').fill('Checking that the amount is exact')
      return { dlg, name }
    }
    // Typed as a person types them: each is the exact number of paise, in the request and on the page (1 paise, 0.1, 19.99, Indian and Western grouping, spaces, leading zeros).
    for (const text of ['0.01', '0.1', '0.30', '19.99', '1,50,000.50', '1,500', ' 2500 ', '007']) {
      const sent = puts.length
      const { dlg, name } = await fill('earning', 'Adjustment', text)
      await dlg.getByRole('button', { name: 'Add the line' }).click()
      await expect(dlg, `${text}: the line was added`).toBeHidden()
      expect(puts, `${text}: one request`).toHaveLength(sent + 1)
      expect(puts[sent].version, `${text}: the request carries the version the page read`).toBe(version)
      const s = await settle(hr(), f!.id)
      expect(s.lines.find((l: any) => l.label === name).amountPaise, `${text} is ${paise(text)} paise`).toBe(paise(text)) // eslint-disable-line @typescript-eslint/no-explicit-any
      await expect(lineNamed(sheet, name).locator('b.tabular-nums').first(), text).toHaveText(rupees(paise(text)))
      version = s.version
    }
    // What is not an amount is refused before anything is sent: too many decimals, an exponent, hex, a comma where none belongs, a sign, a symbol, zero, more than the limit.
    const WORDS = /Enter an amount in rupees/
    const bad: [string, RegExp][] = [['1.005', WORDS], ['1e3', WORDS], ['0x10', WORDS], ['12,50', WORDS], ['1,5', WORDS], ['1,,500', WORDS], ['1500,', WORDS], ['-5', WORDS], ['₹500', WORDS], ['0', /above zero/], ['100000000.01', /cannot be more than/]]
    for (const [text, why] of bad) {
      const sent = puts.length
      const { dlg } = await fill('earning', 'Adjustment', text)
      await dlg.getByRole('button', { name: 'Add the line' }).click()
      await expect(dlg.getByText(why), `${text} is refused`).toBeVisible()
      expect(puts, `${text} was not sent`).toHaveLength(sent)
      await dlg.getByRole('button', { name: 'Cancel' }).click()
      await expect(dlg).toBeHidden()
    }
    // A deduction of 99,99,999.99 turns the net negative: the page shows the server's totals with a minus sign and the words.
    const big = await fill('deduction', 'Other permitted deductions', '99,99,999.99')
    await big.dlg.getByRole('button', { name: 'Add the line' }).click()
    await expect(big.dlg).toBeHidden()
    let s = await settle(hr(), f!.id)
    expect(s.lines.find((l: any) => l.label === big.name).amountPaise).toBe(999999999) // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(s.totals.netPaise).toBeLessThan(0)
    await expectTotals(sheet, s)
    version = s.version
    // A line's own box is filled from its paise exactly, and saving it unchanged changes nothing.
    for (const [name, text] of [['Odd amount 1', '0.01'], ['Odd amount 4', '19.99'], [big.name, '9999999.99']]) {
      await sheet.getByRole('button', { name: `Change the line ${name}` }).click()
      const chg = sheetOf(page, 'Change the line')
      await expect(chg.getByLabel('Amount (₹)')).toHaveValue(text)
      await chg.getByRole('button', { name: 'Save the line' }).click()
      await expect(chg.getByText('Nothing has changed')).toBeVisible()
      await chg.getByRole('button', { name: 'Cancel' }).click()
      await expect(chg).toBeHidden()
    }
    const sent = puts.length
    await sheet.getByRole('button', { name: 'Change the line Odd amount 1' }).click()
    const chg = sheetOf(page, 'Change the line')
    await chg.getByLabel('Amount (₹)').fill('0.02')
    await chg.getByRole('button', { name: 'Save the line' }).click()
    await expect(chg).toBeHidden()
    expect(puts).toHaveLength(sent + 1)
    expect(puts[sent].ops[0]).toMatchObject({ op: 'change', amount: 0.02 })
    expect(puts[sent].version).toBe(version)
    s = await settle(hr(), f!.id)
    expect(s.lines.find((l: any) => l.label === 'Odd amount 1').amountPaise).toBe(2) // eslint-disable-line @typescript-eslint/no-explicit-any
    await expectTotals(sheet, s)
    await expect(sheet.getByRole('list', { name: 'History of the settlement' }).getByText(`Odd amount 1: ${rupees(1)} to ${rupees(2)}`)).toBeVisible()
    await shot(page, 'panel-odd-amounts', { scroll: true })
    // What was typed stays in the boxes: not in the address, the browser's storage or the console.
    expect(page.url()).not.toMatch(/Odd|amount|Checking/)
    expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain('Checking that the amount is exact')
    expect(logged.filter((t) => /Checking that the amount|Odd amount/.test(t))).toEqual([])
  } finally {
    page.off('request', onPut)
    page.off('console', onLog)
  }
})

review('truth: an employee who owes the company is never asked to be paid, and a record closed with nothing paid says it was closed, not paid', async () => {
  const f = await approvedFx('Review Owes', [INCENTIVE, OWED])
  test.skip(!f, NO_SEAT)
  const { page } = admin()
  const sheet = await openPanel(page, f!)
  const s = await settle(admin(), f!.id)
  expect(s.totals.direction).toBe('from_employee')
  await sheet.getByRole('button', { name: 'Record the payment…' }).click()
  const pay = sheetOf(page, 'Record the payment')
  await expect(pay.getByText('The employee owes the company, so nothing is paid to them and MangoFlo collects nothing.')).toBeVisible()
  // The dialog says nothing contradictory: no "pay the employee", and what it asks for is said to close the record.
  await expect(pay).not.toContainText('Pay the employee')
  await expect(pay.getByText('There is nothing to pay the employee.')).toBeVisible()
  await expect(pay).toHaveAccessibleDescription(`${f!.no}: the reference and the day that close it`)
  // Nothing was paid, so the form does not ask how it was paid.
  await expect(pay.getByLabel('How was it recorded?')).toBeVisible()
  await expect(pay.getByLabel('How was it paid?')).toHaveCount(0)
  await shot(page, 'payment-dialog-owes')
  await fillPayment(pay, `VCH-OWES-${stamp()}`, 'Other')
  await pay.getByRole('button', { name: 'Record the payment' }).click()
  await expect(pay).toBeHidden()
  await expect(toast(page, `${f!.no} was closed. Nothing was paid to the employee.`)).toBeVisible()
  await expect(toast(page, /was recorded/)).toHaveCount(0)
  const box = sheet.locator('section[aria-labelledby="set-payment"]')
  await expect(box.getByText('Closed on', { exact: true })).toBeVisible()
  await expect(box.getByText('Recorded as', { exact: true })).toBeVisible()
  await expect(box.getByText('Paid on', { exact: true })).toHaveCount(0)
  await expect(box).toContainText('Nothing was paid to the employee')
  await expect(box).toContainText('Payable by the employee')
  await expect(sheet.getByText('The settlement is recorded as closed: nothing was paid to the employee.')).toBeVisible()
  // The badge at the top of the panel and the line under its title say it too: the server's word for the status, "Paid", is not what happened.
  await expect(sheet.getByText('Closed, nothing paid', { exact: true }).first()).toBeVisible()
  await expect(sheet.getByText('Paid', { exact: true })).toHaveCount(0)
  await expect(sheet).toHaveAccessibleDescription(/ · Closed, nothing paid$/)
  await shot(page, 'panel-closed-owes', { scroll: true, at: '#set-payment' })
  // The list says the same: the server's word for the status is "Paid", but nothing was paid, so the row says it was closed.
  await sheet.getByRole('button', { name: 'Close' }).last().click()
  await expect(sheet).toBeHidden()
  await page.goto('/hrms/settlements')
  await page.getByLabel('Search the settlements').fill(f!.no)
  const listed = page.getByRole('row').filter({ hasText: f!.no })
  await expect(listed).toContainText('Closed, nothing paid')
  await expect(listed.getByText('Paid', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('columnheader', { name: 'Paid or closed on' })).toBeVisible()
  expect((await settle(admin(), f!.id)).payment.direction).toBe('from_employee')
  const rowOf = ok(await call(admin(), 'GET', `/hrms/settlements?q=${encodeURIComponent(f!.no)}`)).items.find((r: { id: string }) => r.id === f!.id)
  expect(rowOf.direction, 'the list row carries the direction of what was recorded').toBe('from_employee')
  await shot(page, 'list-closed-nothing-paid', { at: 'table, ul[aria-label="Settlements"]' })
})

review('money, no answer: a payment request that gets no answer is followed by one reading of the settlement, which says in words that nothing was recorded, and the second try goes through once', async () => {
  const f = await approvedFx('Review Lost A', [INCENTIVE])
  test.skip(!f, NO_SEAT)
  const { page } = admin()
  const posts: string[] = []
  const onPost = (r: { method(): string; url(): string }) => { if (r.method() === 'POST' && /\/payment$/.test(r.url())) posts.push(r.url()) }
  page.on('request', onPost)
  try {
    const sheet = await openPanel(page, f!)
    const gets = reads(page, f!.id)
    await sheet.getByRole('button', { name: 'Record the payment…' }).click()
    const pay = sheetOf(page, 'Record the payment')
    const reference = `UTR-LOST-${stamp()}`
    await fillPayment(pay, reference)
    // The request times out on its way (a gateway's 504): the server never had it.
    expected = new Set([504])
    await page.route(sub(f!.id, 'payment'), (r) => r.fulfill({ status: 504, contentType: 'text/plain', body: 'Gateway Timeout' }))
    const before = gets.length
    await pay.getByRole('button', { name: 'Record the payment' }).click()
    const said = pay.getByRole('alert').filter({ hasText: 'The payment request got no answer' })
    await expect(said).toContainText('shows no payment recorded: it still waits for the payment')
    await expect(said).toContainText('Nothing was recorded, so you can press the button again.')
    expect(gets.length - before, 'the settlement was read once to check').toBe(1)
    expect(posts, 'the payment was sent once so far').toHaveLength(1)
    await expect(pay).toBeVisible()
    await expect(toast(page, /was recorded/)).toHaveCount(0)
    expect((await settle(admin(), f!.id)).status).toBe('approved')
    await shot(page, 'payment-no-answer')
    // Pressed again once the road is clear: it goes through, and only once.
    await page.unroute(sub(f!.id, 'payment'))
    expected = new Set()
    await pay.getByRole('button', { name: 'Record the payment' }).click()
    await expect(pay).toBeHidden({ timeout: 20_000 })
    expect(posts, 'one more request, and it was the only one the server took').toHaveLength(2)
    await expect(toast(page, `The payment of ${f!.no} was recorded.`)).toBeVisible()
    expect((await settle(admin(), f!.id)).status).toBe('paid')
  } finally {
    expected = new Set()
    page.off('request', onPost)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  }
})

review('money, answer lost: a payment that was recorded whose answer never arrived is found recorded by one reading, and the screen says so instead of leaving it unknown', async () => {
  const f = await approvedFx('Review Lost B', [INCENTIVE])
  test.skip(!f, NO_SEAT)
  const { page } = admin()
  const posts: string[] = []
  const onPost = (r: { method(): string; url(): string }) => { if (r.method() === 'POST' && /\/payment$/.test(r.url())) posts.push(r.url()) }
  page.on('request', onPost)
  try {
    const sheet = await openPanel(page, f!)
    const gets = reads(page, f!.id)
    await sheet.getByRole('button', { name: 'Record the payment…' }).click()
    const pay = sheetOf(page, 'Record the payment')
    const reference = `UTR-LOSTB-${stamp()}`
    await fillPayment(pay, reference)
    // The server takes the payment, and the answer is lost on the way back.
    expected = new Set([504])
    await page.route(sub(f!.id, 'payment'), async (route) => { await route.fetch(); await route.fulfill({ status: 504, contentType: 'text/plain', body: 'Gateway Timeout' }) })
    const before = gets.length
    await pay.getByRole('button', { name: 'Record the payment' }).click()
    await expect(pay).toBeHidden({ timeout: 20_000 })
    await expect(toast(page, new RegExp(`did not arrive, but ${f!.no} was read again and shows the payment recorded \\(reference ${reference}`))).toBeVisible()
    expect(gets.length - before, 'the settlement was read once to check').toBe(1)
    expect(posts, 'the payment was sent once').toHaveLength(1)
    await expect(sheet.getByRole('button', { name: 'Record the payment…' })).toHaveCount(0)
    const box = sheet.locator('section[aria-labelledby="set-payment"]')
    await expect(box).toContainText(reference)
    expect((await settle(admin(), f!.id)).status).toBe('paid')
  } finally {
    expected = new Set()
    page.off('request', onPost)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  }
})

review('money twice: while a payment is on its way the dialog cannot be dismissed, so the screen cannot send it a second time', async () => {
  const f = await approvedFx('Review Once', [INCENTIVE])
  test.skip(!f, NO_SEAT)
  const { page } = admin()
  const posts: string[] = []
  const onPost = (r: { method(): string; url(): string }) => { if (r.method() === 'POST' && /\/payment$/.test(r.url())) posts.push(r.url()) }
  page.on('request', onPost)
  // The answer is held back for a few seconds, as on a slow connection.
  await page.route(sub(f!.id, 'payment'), async (route) => { await new Promise((r) => setTimeout(r, 3000)); await route.continue() })
  try {
    const sheet = await openPanel(page, f!)
    await sheet.getByRole('button', { name: 'Record the payment…' }).click()
    const pay = sheetOf(page, 'Record the payment')
    // A payment that is owed to the employee says to pay them outside MangoFlo.
    await expect(pay.getByText('Pay the employee yourself (bank transfer, cash, UPI or cheque)', { exact: false })).toBeVisible()
    const reference = `UTR-ONCE-${stamp()}`
    await fillPayment(pay, reference)
    await pay.getByRole('button', { name: 'Record the payment' }).click()
    await expect.poll(() => posts.length).toBe(1)
    // On its way: Escape, the Close button, a press outside and Cancel do nothing.
    await page.keyboard.press('Escape')
    await expect(pay, 'Escape does not dismiss it').toBeVisible()
    await pay.getByRole('button', { name: 'Close' }).click({ timeout: 3000 })
    await page.mouse.click(8, 8)
    await expect(pay.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await expect(pay).toBeVisible()
    // The settlement behind the dialog is hidden from the reader, but its button is still there and was not pressed again.
    await expect(page.getByRole('dialog', { name: f!.no, includeHidden: true }).getByRole('button', { name: 'Record the payment…', includeHidden: true })).toHaveCount(1)
    // The answer arrives: the dialog closes by itself, and exactly one request was made.
    await expect(pay).toBeHidden({ timeout: 20_000 })
    expect(posts, 'the payment was sent once').toHaveLength(1)
    await expect(toast(page, `The payment of ${f!.no} was recorded.`)).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Record the payment…' })).toHaveCount(0)
    const box = sheet.locator('section[aria-labelledby="set-payment"]')
    await expect(box.getByText('Paid on', { exact: true })).toBeVisible()
    await expect(box).toContainText(reference)
    await expect(sheet.getByText('The payment is recorded. Make the final statement, and release it from Employee Documents when it is to be handed over.')).toBeVisible()
    expect((await settle(admin(), f!.id)).status).toBe('paid')
  } finally {
    page.off('request', onPost)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  }
})

review('races: an approval meets an edit; the preparer is not offered the HR approval; the loser sees the server\'s words and a fresh page, never a success', async () => {
  const f = await verifiedFx('Review Race A', [INCENTIVE])
  test.skip(!f, NO_SEAT)
  // The person who prepared the figures is not offered the HR approval (and the server refuses it too).
  const mine = await openPanel(hr().page, f!)
  await expect(mine.getByRole('button', { name: 'Give the HR approval' })).toBeDisabled()
  await expect(mine.getByText('You prepared these figures, so another HR person or the Super Admin gives the HR approval.')).toBeVisible()
  expect((await settle(hr(), f!.id)).can.hrApprove).toBe(false)
  await mine.getByRole('button', { name: 'Close' }).last().click()
  // The Super Admin has the settlement open and ready to approve; HR then changes a line.
  const { page } = admin()
  const approvals: string[] = []
  const onPost = (r: { method(): string; url(): string }) => { if (r.method() === 'POST' && /\/hr-approve$/.test(r.url())) approvals.push(r.url()) }
  page.on('request', onPost)
  try {
    const sheet = await openPanel(page, f!)
    const give = sheet.getByRole('button', { name: 'Give the HR approval' })
    await expect(give).toBeEnabled()
    const later = `Late bonus ${stamp()}`
    await opsApi(hr(), f!.id, [{ op: 'add', side: 'earning', topic: 'bonus', label: later, amount: 250, reason: 'Added after the confirmations' }])
    expected = new Set([409])
    await give.click()
    await ask(page, 'Give the HR approval?').getByRole('button', { name: 'Give the HR approval' }).click()
    const said = sheet.getByText('That step was not done').locator('xpath=..')
    await expect(said).toContainText('HR approval comes after all three confirmations')
    // The page was read again: the other person's line is there, it is a draft again, and there is nothing to approve.
    await expect(lineNamed(sheet, later)).toBeVisible()
    await expect(sheet.getByText(LABEL.draft, { exact: true }).first()).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Give the HR approval' })).toHaveCount(0)
    for (const name of STEP_NAMES) await expect(sheet.getByRole('list', { name: 'The three confirmations' }).getByRole('listitem').filter({ hasText: name })).toContainText('Not confirmed yet')
    await expect(toast(page, /approval was recorded/)).toHaveCount(0)
    expect(approvals, 'the approval was sent once').toHaveLength(1)
    expect((await settle(admin(), f!.id)).status).toBe('draft')
  } finally {
    expected = new Set()
    page.off('request', onPost)
  }
})

review('races: a change made from an older page carries its version and is refused in the server\'s words; the page is read again and works', async () => {
  const f = await started('Review Race B', [INCENTIVE])
  test.skip(!f, NO_SEAT)
  const { page } = admin()
  const puts: { version: number; ops: { op: string; key?: string }[] }[] = []
  const onPut = (r: { method(): string; url(): string; postData(): string | null }) => { if (r.method() === 'PUT' && /\/lines$/.test(r.url())) puts.push(JSON.parse(r.postData() || '{}')) }
  page.on('request', onPut)
  try {
    const sheet = await openPanel(page, f!)
    const old = (await settle(hr(), f!.id)).version
    const later = `Late adjustment ${stamp()}`
    await opsApi(hr(), f!.id, [{ op: 'add', side: 'earning', topic: 'adjustment', label: later, amount: 123.45, reason: 'Added by another person' }])
    expected = new Set([409])
    await sheet.getByRole('button', { name: 'Remove the line Quarter incentive' }).click()
    await ask(page, 'Remove this line?').getByRole('button', { name: 'Remove the line' }).click()
    await expect(sheet.getByText('That step was not done').locator('xpath=..')).toContainText('The lines were changed by someone else')
    expected = new Set()
    expect(puts, 'one request').toHaveLength(1)
    expect(puts[0].version, 'the request carries the version the page read').toBe(old)
    expect(puts[0].ops[0].op).toBe('remove')
    // Read again: the other person's line is shown, and the line that was not removed is still there.
    await expect(lineNamed(sheet, later)).toBeVisible()
    await expect(lineNamed(sheet, 'Quarter incentive')).toHaveCount(1)
    await expect(toast(page, /was removed|The line was/)).toHaveCount(0)
    expect((await settle(admin(), f!.id)).lines.some((l: any) => l.label === 'Quarter incentive')).toBe(true) // eslint-disable-line @typescript-eslint/no-explicit-any
    // With the fresh version it goes through.
    await sheet.getByRole('button', { name: 'Remove the line Quarter incentive' }).click()
    await ask(page, 'Remove this line?').getByRole('button', { name: 'Remove the line' }).click()
    await expect(lineNamed(sheet, 'Quarter incentive')).toHaveCount(0)
    expect(puts).toHaveLength(2)
    expect(puts[1].version).toBe(old + 1)
  } finally {
    expected = new Set()
    page.off('request', onPut)
  }
})

review('races: a payment meets a cancel, a payment meets another payment with the same reference, a cancel meets a payment, and a reference already used; a reload keeps what the server holds', async () => {
  // (1) The Super Admin fills in the payment; HR cancels the settlement meanwhile: the answer is the server's words and the cancelled state, not a success.
  const c = await approvedFx('Review Race C', [INCENTIVE])
  test.skip(!c, NO_SEAT)
  const { page } = admin()
  const logged: string[] = []
  const onLog = (m: { text(): string }) => { logged.push(m.text()) }
  page.on('console', onLog)
  try {
    const sheetC = await openPanel(page, c!)
    await sheetC.getByRole('button', { name: 'Record the payment…' }).click()
    const payC = sheetOf(page, 'Record the payment')
    await fillPayment(payC, `UTR-C-${stamp()}`)
    ok(await call(hr(), 'POST', `/hrms/settlements/${c!.id}/cancel`, { reason: 'The resignation was withdrawn by the employee', version: (await settle(hr(), c!.id)).version }))
    expected = new Set([409])
    await payC.getByRole('button', { name: 'Record the payment' }).click()
    await expect(payC).toBeHidden()
    await expect(sheetC.getByText('That step was not done').locator('xpath=..')).toContainText(/A payment is recorded after the Super Admin.s approval/)
    await expect(sheetC.getByText('This settlement was cancelled', { exact: true })).toBeVisible()
    await expect(sheetC.getByRole('button', { name: 'Record the payment…' })).toHaveCount(0)
    await expect(toast(page, /was recorded|was closed/)).toHaveCount(0)
    expected = new Set()
    expect((await settle(admin(), c!.id)).status).toBe('cancelled')
    await sheetC.getByRole('button', { name: 'Close' }).last().click()

    // (2) Two people record the same payment with the same reference: the winner is the server's, the loser reads it, HR's cancel meets the payment.
    const d = await approvedFx('Review Race D', [INCENTIVE], admin())
    test.skip(!d, NO_SEAT)
    const other = who.hr2 ?? admin()
    const REF_D = `UTR-D-${stamp()}`
    const sheetD = await openPanel(page, d!)
    const mineD = await openPanel(hr().page, d!)
    await sheetD.getByRole('button', { name: 'Record the payment…' }).click()
    const payD = sheetOf(page, 'Record the payment')
    await fillPayment(payD, REF_D)
    await payApi(other, d!.id, REF_D)
    expected = new Set([409])
    await payD.getByRole('button', { name: 'Record the payment' }).click()
    await expect(payD).toBeHidden()
    await expect(sheetD.getByText('That step was not done').locator('xpath=..')).toContainText('The payment of this settlement is already recorded.')
    await expect(toast(page, `The payment of ${d!.no} was recorded.`)).toHaveCount(0)
    const boxD = sheetD.locator('section[aria-labelledby="set-payment"]')
    await expect(boxD).toContainText(REF_D)
    await expect(sheetD.getByText(LABEL.paid, { exact: true }).first()).toBeVisible()
    if (who.hr2 && HR2) await expect(boxD).toContainText(HR2.name)
    // HR still has the old panel: cancelling is refused in the server's words and the panel reads the paid state.
    await mineD.getByRole('button', { name: 'Cancel the settlement…' }).click()
    const cancel = sheetOf(hr().page, 'Cancel this settlement?')
    await cancel.getByLabel('Why is it cancelled?').fill('Cancelled from an older page')
    await cancel.getByRole('button', { name: 'Cancel the settlement' }).click()
    await expect(cancel).toBeHidden()
    await expect(mineD.getByText('That step was not done').locator('xpath=..')).toContainText('This settlement is paid: cancelling is not possible.')
    await expect(toast(hr().page, /was cancelled/)).toHaveCount(0)
    await expect(mineD.getByText(LABEL.paid, { exact: true }).first()).toBeVisible()
    await expect(mineD.getByRole('button', { name: 'Cancel the settlement…' })).toHaveCount(0)
    expected = new Set()
    expect((await settle(admin(), d!.id)).status).toBe('paid')
    await mineD.getByRole('button', { name: 'Close' }).last().click()
    // A reload keeps the state the server holds.
    await page.reload()
    const again = sheetOf(page, d!.no)
    await expect(again.getByRole('heading', { name: 'Totals' })).toBeVisible()
    await expect(again.locator('section[aria-labelledby="set-payment"]')).toContainText(REF_D)
    await expect(again.getByRole('button', { name: 'Record the payment…' })).toHaveCount(0)
    await again.getByRole('button', { name: 'Close' }).last().click()

    // (3) A reference used for another settlement is refused beside the field whatever its capitals and spaces: nothing closes and nothing is read again.
    const e = await approvedFx('Review Race E', [INCENTIVE])
    test.skip(!e, NO_SEAT)
    const sheetE = await openPanel(page, e!)
    await sheetE.getByRole('button', { name: 'Record the payment…' }).click()
    const payE = sheetOf(page, 'Record the payment')
    await fillPayment(payE, REF_D.toLowerCase().replace('-d-', ' - d - '))
    expected = new Set([409])
    await payE.getByRole('button', { name: 'Record the payment' }).click()
    await expect(payE.getByText(/payment reference is already used/i)).toBeVisible({ timeout: 15_000 })
    await expect(payE).toBeVisible()
    await expect(sheetE.getByText('That step was not done')).toHaveCount(0)
    await expect(toast(page, /was recorded|was closed/)).toHaveCount(0)
    expected = new Set()
    expect((await settle(admin(), e!.id)).status).toBe('approved')
    await payE.getByRole('button', { name: 'Cancel' }).click()
    // Nothing typed went to the address, the browser's storage or the console.
    expect(page.url()).not.toContain(REF_D)
    expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain(REF_D)
    expect(logged.filter((t) => t.includes(REF_D) || t.includes('Cancelled from an older page'))).toEqual([])
  } finally {
    expected = new Set()
    page.off('console', onLog)
  }
})

review('truth: an approval given before a source moved is not one to act on: the page says do not pay, and never tells anyone to pay the employee', async () => {
  const f = await approvedFx('Review Moved', [INCENTIVE])
  test.skip(!f, NO_SEAT)
  const { page } = admin()
  await page.route(settlementUrl(f!.id), async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const json = await res.json()
    json.data.freshness = { checkedAt: new Date().toISOString(), stale: true, differences: [{ key: 'final_salary', label: 'Final salary for 2027-01', change: 'changed', storedPaise: 50000, nowPaise: 60000 }] }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  })
  try {
    const sheet = await openPanel(page, f!)
    await expect(sheet.getByText('This was approved, but the figures no longer agree with their sources (see below). Do not pay yet: recalculate, check what changed, and have it confirmed and approved again.')).toBeVisible()
    await expect(sheet).not.toContainText('Pay the employee')
    await expect(sheet.getByRole('button', { name: 'Record the payment…' })).toBeDisabled()
    await expect(sheet.getByText('The payment cannot be recorded while something is missing or the figures have moved: see the approvals above.')).toBeVisible()
    await shot(page, 'panel-approved-but-moved', { scroll: true })
  } finally {
    await page.unroute(settlementUrl(f!.id))
  }
})

review('truth: a Finance entry that could not be made is a warning, not a success', async () => {
  const f = await approvedFx('Review Finance', [INCENTIVE])
  test.skip(!f, NO_SEAT)
  await payApi(admin(), f!.id, `UTR-FIN-${stamp()}`)
  const { page } = admin()
  const failed = (s: any) => ({ ...s, payment: { ...s.payment, finance: { state: 'failed', label: 'The expense entry could not be made. Try again.', expenseId: null, reason: 'unreachable' } } }) // eslint-disable-line @typescript-eslint/no-explicit-any
  await page.route(settlementUrl(f!.id), async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const json = await res.json()
    json.data = failed(json.data)
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  })
  await page.route(sub(f!.id, 'finance'), async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: failed(await settle(admin(), f!.id)) }) }))
  try {
    const sheet = await openPanel(page, f!)
    const finance = sheet.locator('[aria-label="Finance"]')
    await expect(finance).toContainText(FINANCE.failed)
    await finance.getByRole('button', { name: 'Retry posting' }).click()
    const shown = toast(page, 'The expense entry could not be made. Try again.')
    await expect(shown).toBeVisible()
    expect(await shown.getAttribute('data-type'), 'a failure is not dressed as a success').not.toBe('success')
  } finally {
    await page.unroute(settlementUrl(f!.id))
    await page.unroute(sub(f!.id, 'finance'))
  }
})

review('truth: the employee is told nothing until HR releases the statement, and then in the app; the link to the statement is not kept on the page', async ({ browser }) => {
  const f = await approvedFx('Review Told', [INCENTIVE])
  test.skip(!f, NO_SEAT)
  const leaver = { api: await browser.newContext(), email: f!.p.email } as unknown as Who
  try {
    const told = async () => ((ok(await call(leaver, 'GET', '/notifications')).items ?? []) as { type: string; title: string }[]).filter((n) => /^hrms\./.test(n.type))
    await payApi(admin(), f!.id, `UTR-TOLD-${stamp()}`)
    ok(await call(admin(), 'POST', `/hrms/settlements/${f!.id}/statement`, { version: (await settle(hr(), f!.id)).version }), 201)
    // Through the whole settlement (lines, confirmations, approvals, payment, statement) the employee was told nothing.
    expect(await told(), 'the employee was told nothing').toEqual([])
    const { page } = admin()
    await page.goto('/hrms/settlements')
    await expect(page.getByText('The only thing that reaches them is the release of the statement: when HR releases it from Employee Documents, they are told in the app that a document is ready with HR.')).toBeVisible()
    const sheet = await openPanel(page, f!)
    const statement = sheet.locator('section[aria-labelledby="set-statement"]')
    await expect(statement).toContainText('Releasing it tells the employee, in the app, that a document is ready with HR; it is emailed only if you choose that there and mail is set up.')
    // A browser that refuses the new tab gets the link on the page; closing the panel takes it away.
    await page.evaluate(() => { const w = window as unknown as { __open?: typeof window.open }; w.__open = window.open; window.open = () => null })
    try {
      await statement.getByRole('button', { name: 'Open the statement' }).click()
      const offered = sheet.getByRole('status').filter({ hasText: 'Your browser did not open a new tab' })
      await expect(offered.getByRole('link', { name: 'Open the statement' })).toBeVisible()
      await sheet.getByRole('button', { name: 'Close' }).last().click()
      await expect(page.locator('a[href*="/files/"]')).toHaveCount(0)
    } finally {
      await page.evaluate(() => { const w = window as unknown as { __open?: typeof window.open }; if (w.__open) window.open = w.__open })
    }
    // What the words promise is what happens: releasing the statement tells the employee in the app.
    const doc = (await settle(hr(), f!.id)).statement
    ok(await call(approver(), 'POST', `/hrms/documents/${doc.documentId}/release`, {}))
    const after = await told()
    expect(after.some((n) => n.type === 'hrms.document.ready'), 'releasing the statement tells the employee in the app').toBe(true)
    expect(after.filter((n) => /settlement/.test(n.type)), 'the settlement itself never told them').toEqual([])
  } finally {
    await (leaver.api as BrowserContext).close()
  }
})

review('the leaver: an HR person whose own settlement exists gets a 404 on every route, and no notice, count, badge or list shows it', async () => {
  test.skip(!who.hr3 || !SET.HR3, 'The plan has no free seat for a third HR login')
  const id = SET.HR3.id
  // HR moves it on, so that the other HR people are told (and the leaver is not).
  await unconfirmed(admin(), id)
  await confirmApi(admin(), id)
  const text = (n: { title: string; body?: string; link?: string }) => `${n.title} ${n.body ?? ''} ${n.link ?? ''}`
  const others = (ok(await call(hr(), 'GET', '/notifications')).items ?? []) as { title: string; body?: string; link?: string }[]
  expect(others.some((n) => text(n).includes(SET.HR3.no)), 'the other HR people were told').toBe(true)
  const mine = (ok(await call(who.hr3, 'GET', '/notifications')).items ?? []) as { title: string; body?: string; link?: string }[]
  expect(mine.filter((n) => text(n).includes(SET.HR3.no) || text(n).includes(id))).toEqual([])
  const c3 = ok(await call(who.hr3, 'GET', '/hrms/settlements?limit=1')).counts as Record<string, number>
  const c1 = await counts()
  expect(c3.all).toBe(c1.all - 1)
  expect(c3.verified).toBe(c1.verified - 1)
  const { page } = who.hr3
  const waiting = c3.verified + c3.hr_approved + c3.approved
  await page.goto('/hrms')
  const link = menu(page).getByRole('link', { name: /Full & Final Settlement/ })
  await expect(link).toBeVisible()
  // The count is the server's, less their own settlement; spoken with the link (its name) and shown as a number.
  if (waiting) await expect(link).toHaveAccessibleName(new RegExp(`${waiting} waiting for approval or payment`))
  if (waiting) await expect(link).toContainText(String(waiting))
  await page.getByRole('button', { name: /^Notifications/ }).click()
  await expect(page.getByRole('menuitem').filter({ hasText: SET.HR3.no })).toHaveCount(0)
  await page.keyboard.press('Escape')
  // Every route is a 404 for them, as for an unknown settlement.
  const v = 1
  const tries: [string, string, unknown?][] = [
    ['GET', `/hrms/settlements/${id}`],
    ['PUT', `/hrms/settlements/${id}/lines`, { version: v, ops: [{ op: 'restore', key: 'final_salary' }] }],
    ['POST', `/hrms/settlements/${id}/recalculate`, {}],
    ['POST', `/hrms/settlements/${id}/verify`, { step: 'attendanceSalary', version: v }],
    ['POST', `/hrms/settlements/${id}/hr-approve`, { version: v }],
    ['POST', `/hrms/settlements/${id}/approve`, { version: v }],
    ['POST', `/hrms/settlements/${id}/payment`, { reference: 'LEAVER-REF', date: T.today, mode: 'bank', version: v }],
    ['POST', `/hrms/settlements/${id}/finance`, {}],
    ['POST', `/hrms/settlements/${id}/statement`, {}],
    ['GET', `/hrms/settlements/${id}/statement/open?mode=view`],
    ['POST', `/hrms/settlements/${id}/cancel`, { reason: 'Not theirs to cancel' }],
    ['POST', `/hrms/exits/${CASE.HR3.id}/settlement`, {}],
  ]
  for (const [method, path, body] of tries) {
    const r = await call(who.hr3, method as 'GET', path, body)
    expect(r.status, `${method} ${path}`).toBe(404)
  }
  // The Super Admin and the other HR people still see it.
  expect((await settle(admin(), id)).id).toBe(id)
})

review('a distributor and a dealer login are sent to their own portal from the settlement page and make no settlement request', async ({ browser }) => {
  for (const email of ['distributor@demo.local', 'dealer@demo.local']) {
    const w = await person(browser, email)
    try {
      await w.page.goto('/hrms/settlements')
      await expect(w.page, email).toHaveURL(/\/portal/)
      await w.page.goto(`/hrms/settlements?settlement=${SET.B.id}`)
      await expect(w.page, email).toHaveURL(/\/portal/)
      expect(w.reqs, `${email} made settlement requests`).toEqual([])
    } finally {
      await w.ctx.close()
      await w.api.close()
    }
  }
})
