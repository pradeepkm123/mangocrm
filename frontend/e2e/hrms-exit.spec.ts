import type { APIRequestContext, Browser, BrowserContext, Locator, Page, Route } from '@playwright/test'
import { runInNewContext } from 'node:vm'
import { test, expect, signIn, PASSWORD } from './fixtures'
import { keepPagesMoving } from './keep-moving'

/**
 * Human Resources, phase H4: resignation, notice, exit clearance, handover, exit interview, letters and closing (docs/modules/hrms.md, "Phase H4").
 * Only HR (hr@demo.local) and the Super Admin (admin@demo.local) run any of it: the leaver has no page and is told nothing, and a manager, Finance,
 * an ordinary employee and a partner login see nothing and make no request. The tests follow one resignation through its whole life: recorded (a
 * second open case for the same person refused), the recorder cannot review it, the Super Admin reviews and approves it, the notice is waived, an
 * exit interview is scheduled, the handover is given to a colleague, the clearance is worked item by item, the letters are refused until the
 * clearance is complete, made as drafts, approved and released, and the exit is completed (which switches the sign-in off). Other tests withdraw a
 * case, close one early as the Super Admin, and check that an HR person who is leaving cannot see their own case.
 *
 * The people who leave are made through the API for the run (a throwaway login each, never one of the demo logins); the company's own sample
 * employees are used when the plan has no free seat. The tests run in order and share their browsers (one sign-in per person: the sign-in limit
 * is 30 in 15 minutes). Set SHOTS to a folder to also take screenshots (desktop light and phone dark) at the key moments.
 */

const stamp = () => String(Date.now() % 100000)
/** A tiny PDF: the papers and the evidence of a case. */
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n')
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`)
  x.setUTCDate(x.getUTCDate() + n)
  return x.toISOString().slice(0, 10)
}
/** A day as the pages show it (India time). */
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' })

/** `api` signs in on its own (a separate browser context): a second sign-in in the page's own context would replace the page's session cookie. */
type Who = { ctx: BrowserContext; api: BrowserContext; page: Page; problems: string[]; email: string; exits: string[] }
type Res = { status: number; data: any; error?: { code?: string; message?: string; details?: any }; meta?: any } // eslint-disable-line @typescript-eslint/no-explicit-any
type Person = { id: string; name: string; email: string; made: boolean }
const who: Record<string, Who> = {}
/** Requests a test provokes on purpose (a duplicate case, a case that is not found), by status. */
let expected = new Set<number>()
const notes: string[] = []

async function person(browser: Browser, email: string): Promise<Who> {
  const ctx = await browser.newContext()
  await keepPagesMoving(ctx)
  // The month-end backup reminder opens a dialog over an admin's page 2.5 s after it loads, in the first days of a month: "Remind me later".
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  const page = await ctx.newPage()
  const problems: string[] = []
  const exits: string[] = []
  page.on('console', (m) => { if (m.type() === 'error' && !(expected.size && /status of (\d+)/.test(m.text()) && expected.has(Number(/status of (\d+)/.exec(m.text())?.[1])))) problems.push(`console: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 400 && !expected.has(r.status())) problems.push(`http ${r.status()} ${r.request().method()} ${r.url()}`)
  })
  page.on('request', (r) => { if (r.url().includes('/api/v1/hrms/exits')) exits.push(`${r.method()} ${new URL(r.url()).pathname}`) })
  await signIn(page, email)
  return { ctx, api: await browser.newContext(), page, problems, email, exits }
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

// ----- What the run works with -----
const T: Record<string, string> = {}
let A: Person // the leaver who goes through everything
let D: Person // the leaver the Super Admin closes early
let B: Person // withdrawn
let C: Person // holds a laptop
let HR2: Person | null = null // a second HR person who is leaving
let RECEIVER = { id: '', name: '' } // who takes the work over
const CASE: Record<string, { id: string; no: string }> = {}
const SERIAL = `EXIT-${stamp()}`

const NAV = ['Resignations', 'Notice Period Tracking', 'Exit Clearance', 'Exit Interviews', 'Relieving & Experience Letters']
const PAGES: [string, string][] = [
  ['/hrms/exits', 'Resignations'],
  ['/hrms/exits/notice', 'Notice Period Tracking'],
  ['/hrms/exits/clearance', 'Exit Clearance'],
  ['/hrms/exits/interviews', 'Exit Interviews'],
  ['/hrms/exits/letters', 'Relieving & Experience Letters'],
]

/** The sidebar. */
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' })
/** A row of the desktop table that mentions the text. */
const row = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text })
/** The number above a label in a row of figures. */
const figure = (group: Locator, label: string) => group.getByText(label, { exact: true }).locator('xpath=preceding-sibling::b')
const records = (n: number) => new RegExp(`^${n} records?\\b`)
const sheetOf = (page: Page, title: string | RegExp) => page.getByRole('dialog', { name: title })
/** A small label to tell apart the dialogs that are open over a panel. */
const caseNoIn = (s: string) => /EXT-\d{4}-\d{4}/.exec(s)?.[0] || ''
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

/** The counted progress shown by a clearance bar, checked against its own arithmetic. */
async function progress(scope: Locator) {
  const text = (await scope.getByRole('progressbar', { name: 'Clearance progress' }).first().getAttribute('aria-valuetext')) || ''
  const m = /^(\d+) of (\d+) completed, (\d+)%$/.exec(text)
  expect(m, `the progress text "${text}"`).toBeTruthy()
  const [done, total, pct] = [Number(m![1]), Number(m![2]), Number(m![3])]
  expect(pct, text).toBe(Math.round((done / total) * 100))
  return { done, total, pct, text }
}
/** What the server counts for a case now (the number every page must show). */
const serverProgress = async (id: string) => {
  const c = ok(await call(admin(), 'GET', `/hrms/exits/${id}`))
  return c.clearance.progress as { completed: number; total: number; percent: number }
}
/**
 * With the settlement phase in the tree, a case is not ready to close until its full and final settlement is paid. That page is another phase's:
 * its own routes take the settlement here from the first figures to the payment (three confirmations, HR's approval, the Super Admin's, the payment).
 */
async function paySettlement(caseId: string) {
  let s = ok(await call(hr(), 'POST', `/hrms/exits/${caseId}/settlement`, {}), 201)
  // A figure the calculation cannot know (a salary month with no payslip) is confirmed as nothing owed, with a reason.
  const open = ((s.readiness ?? []) as { code: string; key: string }[]).filter((b) => b.code === 'unexplained').map((b) => b.key)
  if (open.length) s = ok(await call(hr(), 'PUT', `/hrms/settlements/${s.id}/lines`, { version: s.version, ops: open.map((key) => ({ op: 'override', key, amount: 0, reason: 'Nothing is owed in this test run' })) }))
  for (const step of ['attendanceSalary', 'incentivesClaims', 'benefitsDeductions']) s = ok(await call(hr(), 'POST', `/hrms/settlements/${s.id}/verify`, { step, version: s.version }))
  s = ok(await call(admin(), 'POST', `/hrms/settlements/${s.id}/hr-approve`, { version: s.version }))
  s = ok(await call(admin(), 'POST', `/hrms/settlements/${s.id}/approve`, { version: s.version }))
  ok(await call(admin(), 'POST', `/hrms/settlements/${s.id}/payment`, { reference: `E2E-${stamp()}`, date: T.today, mode: 'bank', version: s.version }))
}
const counts = async () => ok(await call(admin(), 'GET', '/hrms/exits?limit=1')).counts as Record<string, number>

/** Controls of a phone-size screen that are smaller than 36 px (printed at the end; the ones of this phase are fixed). */
async function targets(page: Page, label: string) {
  const found = await page.evaluate(() => {
    const out: string[] = []
    const seen = new Set<Element>()
    document.querySelectorAll('[role=dialog] :is(button, a, select, input:not([type=hidden]):not([type=file]), textarea, [role=tab], [role=radio]), main :is(button, a, select, input:not([type=hidden]):not([type=file]), textarea, [role=tab], [role=radio])').forEach((el) => {
      if (seen.has(el)) return
      seen.add(el)
      // A checkbox is tapped through its label: that is the target that counts.
      const r = (el.tagName === 'INPUT' ? el.closest('label') || el : el).getBoundingClientRect()
      const st = getComputedStyle(el)
      if (!r.width || !r.height || st.visibility === 'hidden' || st.display === 'none' || el.closest('.sr-only')) return
      if (r.height < 35.5) out.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}" ${Math.round(r.height)}px`)
    })
    return out
  })
  for (const f of found) small.add(`${label}: ${f}`)
}

/**
 * Waits until the page has laid itself out for the window it now has. The landing pages plan their rows from the width they measure (a
 * ResizeObserver), which runs a frame after the window changes size: read at once, a page that was 1440 px wide still holds its wide plan
 * and reads 410 px at 390. Two frames and a short pause later it has settled, and that settled layout is what must fit.
 */
const settled = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 50)))))

/** Screenshots of the screen as it is: desktop light, then phone dark (also checks the page does not scroll sideways at 390 px). */
async function shot(page: Page, name: string, { scroll = false }: { scroll?: boolean } = {}) {
  const dir = process.env.SHOTS
  const sideways = async (label: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth), `${label}: the page scrolls sideways at 390 px`).toBeLessThanOrEqual(390)
  const down = () => page.evaluate(() => document.querySelectorAll('[role=dialog] .overflow-y-auto').forEach((e) => { e.scrollTop = e.scrollHeight }))
  const up = () => page.evaluate(() => document.querySelectorAll('[role=dialog] .overflow-y-auto').forEach((e) => { e.scrollTop = 0 }))
  if (!dir) {
    await page.setViewportSize({ width: 390, height: 844 })
    await settled(page)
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
  if (scroll) { await down(); await page.waitForTimeout(150); await page.screenshot({ path: `${dir}/${name}-desktop-light-end.png` }); await up() }
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${dir}/${name}-phone-dark.png` })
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
  const email = `exit.e2e.${n}@example.com`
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
const mk = async (w: Who, p: Person, body: Record<string, unknown> = {}) => {
  const c = ok(await call(w, 'POST', '/hrms/exits', { userId: p.id, receivedOn: T.today, resignationDate: addDays(T.today, -2), proposedLastDay: addDays(T.today, 28), reasonCategory: 'better_opportunity', ...body }), 201)
  return { id: c.id as string, no: c.caseNo as string }
}

test.describe.configure({ mode: 'serial', timeout: 240_000 })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000)
  who.hr = await person(browser, 'hr@demo.local')
  who.admin = await person(browser, 'admin@demo.local')
  T.today = ok(await call(admin(), 'GET', '/hrms/exits?limit=1')).today
  expect(T.today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  A = (await newUser('Leaver Alpha', 'sales_executive', 'Sales Executive')) ?? (await sample('Senthil Kumar'))
  D = (await newUser('Leaver Delta', 'sales_executive', 'Sales Executive')) ?? (await sample('Vignesh Ravi'))
  HR2 = await newUser('Second HR', 'hr', 'HR Executive')
  B = await sample('Bala Murugan')
  C = await sample('Ganesh Pandian')
  // Whoever takes the work over must be able to see leads and customers (the server says so): the sales login does.
  const team = ok(await call(admin(), 'GET', '/users')) as { id: string; name: string; email: string }[]
  const sales = team.find((u) => u.email === 'sales@demo.local')
  RECEIVER = sales ? { id: sales.id, name: sales.name } : { id: '', name: '' }
  expect(RECEIVER.id, 'the colleague who takes the work over').toBeTruthy()
  // What the letters print: the profile of the person (employee code, department, join date) and their title.
  ok(await call(admin(), 'PATCH', `/hrms/employees/${A.id}/profile`, { employeeCode: `EX-${stamp()}`, department: 'Sales', joinDate: addDays(T.today, -400) }))
  // What A holds: four open leads and one open to-do (the handover moves them).
  for (let i = 1; i <= 4; i += 1) ok(await call(admin(), 'POST', '/leads', { firstName: 'Exit', lastName: `Lead ${stamp()}-${i}`, assigneeId: A.id, allowDuplicate: true }), 201)
  ok(await call(admin(), 'POST', '/tasks', { title: `Exit hand-over call ${stamp()}`, date: T.today, assigneeId: A.id }), 201)
  // C holds a laptop: its asset item cannot be cleared by hand.
  const laptop = ok(await call(admin(), 'POST', '/hrms/assets', { category: 'laptop', brand: 'Dell', model: 'Latitude E2E', serial: SERIAL }), 201)
  ok(await call(admin(), 'POST', `/hrms/assets/${laptop.id}/assign`, { userId: C.id }), 201)
  CASE.B = await mk(admin(), B)
  CASE.C = await mk(admin(), C)
})
test.afterAll(async () => {
  const bad = Object.entries(who).flatMap(([name, w]) => w.problems.map((p) => `${name}: ${p}`))
  await Promise.all(Object.values(who).flatMap((w) => [w.ctx.close(), w.api.close()]))
  if (notes.length) console.log(`Notes: ${notes.join(' | ')}`)
  if (small.size) console.log(`Controls under 36 px at 390 px:\n${[...small].join('\n')}`)
  expect(bad, bad.join('\n')).toEqual([])
})

test('HR records a resignation with a paper; a second open case for the same person is refused', async () => {
  const { page, ctx } = hr()
  const opened: string[] = []
  page.on('request', (r) => { if (/\/hrms\/exits\/[a-f0-9]{24}\/files\/[a-f0-9]{24}/.test(r.url())) opened.push(r.url()) })
  await page.goto('/hrms/exits')
  await expect(page.getByRole('heading', { name: 'Resignations', level: 1 })).toBeVisible()

  // The menu holds the five pages under their own heading; nothing of it is offered to the leaver (they have no page).
  const group = menu(page).getByRole('group', { name: 'Exit Management' })
  for (const n of NAV) await expect(group.getByRole('link', { name: new RegExp(`^${n}`) })).toBeVisible()

  // Every figure is the server's.
  const figures = page.getByRole('group', { name: 'Resignation counts' })
  const before = await counts()
  await expect(figure(figures, 'Open cases')).toHaveText(String(before.open))
  await expect(figure(figures, 'Waiting for review')).toHaveText(String(before.recorded))
  await expect(page.getByRole('tab', { name: `All (${before.all})` })).toBeVisible()
  await shot(page, 'resignations-list')

  await page.getByRole('button', { name: 'Record a resignation' }).first().click()
  const form = sheetOf(page, 'Record a resignation')
  await form.getByRole('button', { name: 'Record the resignation' }).click()
  for (const t of ['Choose the employee who is leaving', 'Choose the date of the resignation', 'Choose the proposed last working day', 'Choose why they are leaving']) await expect(form.getByText(t)).toBeVisible()

  await form.getByLabel('Search for the employee who is leaving', { exact: true }).fill(A.name)
  await form.getByRole('list', { name: /matching people/ }).getByRole('button', { name: new RegExp(A.name) }).click()
  await expect(form.getByRole('button', { name: new RegExp(`Change the person \\(now ${A.name}`) })).toBeVisible()
  await form.getByLabel('Resignation date', { exact: true }).fill(addDays(T.today, -2))
  await form.getByLabel('Proposed last working day', { exact: true }).fill(addDays(T.today, 28))
  await form.getByLabel('Why are they leaving?').selectOption('better_opportunity')
  await form.getByLabel('Remarks (optional)').fill('Recorded from the letter that was handed in.')
  // A different notice period needs a reason when it is not the company's.
  await form.getByRole('checkbox', { name: 'This case has a different notice period' }).check()
  await form.getByLabel('Notice days').fill('20')
  await form.getByRole('button', { name: 'Record the resignation' }).click()
  await expect(form.getByText(/Say why this case has 20/)).toBeVisible()
  await form.getByRole('checkbox', { name: 'This case has a different notice period' }).uncheck()
  await expect(form.getByText(/Say why this case has 20/)).toHaveCount(0)
  await form.getByLabel('Supporting papers', { exact: true }).setInputFiles({ name: 'resignation-letter.pdf', mimeType: 'application/pdf', buffer: PDF })
  await expect(form.getByRole('list', { name: 'Supporting papers: the files' }).getByText('resignation-letter.pdf')).toBeVisible()
  await shot(page, 'record-dialog', { scroll: true })
  await form.getByRole('button', { name: 'Record the resignation' }).click()

  // The case opens in its panel.
  const sheet = sheetOf(page, /^EXT-\d{4}-\d{4}$/)
  await expect(sheet).toBeVisible({ timeout: 15_000 })
  const no = caseNoIn((await sheet.textContent()) || '')
  const id = new URL(page.url()).searchParams.get('exit') || ''
  expect(no).toMatch(/^EXT-\d{4}-\d{4}$/)
  expect(id).toMatch(/^[a-f0-9]{24}$/)
  CASE.A = { id, no }
  await expect(sheet.getByText('It waits for an HR review.')).toBeVisible()
  // The steps, the dates and the notice are the server's: twelve steps, the recording done, the review next.
  const steps = sheet.getByRole('list', { name: 'The twelve steps of the exit' })
  await expect(steps.getByRole('listitem')).toHaveCount(12)
  await expect(steps.locator('[aria-current="step"]')).toContainText('HR review')
  await expect(sheet.getByText(day(addDays(T.today, 28))).first()).toBeVisible()
  // The person who recorded it cannot review it, and the panel says why.
  await expect(sheet.getByRole('button', { name: 'Review', exact: true })).toBeDisabled()
  await expect(sheet.getByText('You recorded this resignation, so another HR person or the Super Admin reviews it.')).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled()
  // The paper opens through the audited link, in a new tab, and only when asked.
  expect(opened).toHaveLength(0)
  await openInTab(ctx, () => sheet.getByRole('list', { name: 'Supporting papers' }).getByRole('button', { name: 'Open resignation-letter.pdf' }).click())
  expect(opened).toHaveLength(1)
  // The panel says where an opening is kept: the server writes it to the audit history, not to the case's own History list.
  await expect(sheet.getByText('every opening is recorded in the audit history (it is not listed under History below)', { exact: false })).toBeVisible()
  await shot(page, 'case-recorded', { scroll: true })
  await sheet.getByRole('button', { name: 'Close' }).last().click()
  await expect(sheet).toBeHidden()
  await expect(page).not.toHaveURL(/exit=/)

  // The list counts it.
  await expect(row(page, no)).toBeVisible()
  const after = await counts()
  expect(after.open).toBe(before.open + 1)
  await expect(figure(figures, 'Open cases')).toHaveText(String(after.open))

  // A second open case for the same person is refused beside the employee, in the server's words.
  expected = new Set([409])
  try {
    await page.getByRole('button', { name: 'Record a resignation' }).first().click()
    const again = sheetOf(page, 'Record a resignation')
    await again.getByLabel('Search for the employee who is leaving', { exact: true }).fill(A.name)
    await again.getByRole('list', { name: /matching people/ }).getByRole('button', { name: new RegExp(A.name) }).click()
    await again.getByLabel('Resignation date', { exact: true }).fill(addDays(T.today, -1))
    await again.getByLabel('Proposed last working day', { exact: true }).fill(addDays(T.today, 29))
    await again.getByLabel('Why are they leaving?').selectOption('relocation')
    await again.getByRole('button', { name: 'Record the resignation' }).click()
    await expect(again.getByText(new RegExp(`already has an open resignation \\(${no}\\)`))).toBeVisible()
    await again.getByRole('button', { name: 'Cancel' }).click()
    await expect(again).toBeHidden()
  } finally {
    expected = new Set()
  }
})

test('HR adds a management note and edits the case; the handover cannot be given before approval; the settings open', async () => {
  const { page } = hr()
  await page.goto(`/hrms/exits?exit=${CASE.A.id}`)
  const sheet = sheetOf(page, CASE.A.no)
  await expect(sheet).toBeVisible()
  const note = `Discussed the handover plan ${stamp()}`
  await sheet.getByLabel('Add a note').fill(note)
  await sheet.getByRole('button', { name: 'Add the note' }).click()
  await expect(sheet.getByRole('list', { name: 'Management notes' }).getByText(note)).toBeVisible()

  // Edit: nothing changed is said so; a change is saved and shown.
  await sheet.getByRole('button', { name: 'Edit', exact: true }).click()
  const edit = sheetOf(page, `Edit ${CASE.A.no}`)
  await edit.getByRole('button', { name: 'Save the changes' }).click()
  await expect(page.getByText('Nothing was changed')).toBeVisible()
  const remarks = `Recorded from the letter, notice of thirty days ${stamp()}`
  await edit.getByLabel('Remarks (optional)').fill(remarks)
  await edit.getByRole('button', { name: 'Save the changes' }).click()
  await expect(edit).toBeHidden()
  await expect(sheet.getByText(remarks)).toBeVisible()
  await sheet.getByRole('button', { name: 'Close' }).last().click()

  // The handover shows what is held, but giving it to a colleague waits for the approval (the server says so too).
  await page.goto(`/hrms/exits/clearance?case=${CASE.A.id}`)
  const clr = sheetOf(page, `Clearance: ${CASE.A.no}`)
  await expect(clr).toBeVisible()
  const card = clr.getByRole('listitem').filter({ has: page.getByText('Work and project handover', { exact: true }) })
  await expect(card.getByText(/4 open leads/)).toBeVisible()
  await card.getByRole('button', { name: 'Open the handover' }).click()
  const hand = clr.getByRole('group', { name: 'Hand over what this person holds' })
  await expect(hand.getByRole('radio', { name: 'Leads (4)' })).toBeVisible()
  await expect(hand.getByRole('radio', { name: 'To-dos (1)' })).toBeVisible()
  await expect(hand.getByText('Giving these to a colleague opens once the Super Admin has approved the resignation.')).toBeVisible()
  await expect(hand.getByRole('button', { name: /^Give / })).toHaveCount(0)
  await shot(page, 'handover-before-approval', { scroll: true })
  const refused = await call(hr(), 'POST', `/hrms/exits/${CASE.A.id}/handover/reassign`, { kind: 'leads', toUserId: RECEIVER.id, all: true })
  expect(refused.status).toBe(409)
  expect(refused.error?.message).toContain('approved the resignation')

  // Settings: the company's notice period and the approver of each item (read only here).
  await page.goto('/hrms/exits')
  await page.getByRole('button', { name: 'Settings' }).click()
  const settings = sheetOf(page, 'Exit settings')
  await expect(settings.getByLabel('Days of notice for a new resignation')).toBeVisible()
  await expect(settings.getByRole('button', { name: 'Save the settings' })).toBeDisabled()
  await shot(page, 'settings', { scroll: true })
  await settings.getByRole('button', { name: 'Close' }).last().click()
})

test('the Super Admin reviews; only the Super Admin approves; HR sees the buttons stay off', async () => {
  const a = admin().page
  const h = hr().page
  await a.goto(`/hrms/exits?exit=${CASE.A.id}`)
  const sheet = sheetOf(a, CASE.A.no)
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Review', exact: true })).toBeEnabled()
  await sheet.getByRole('button', { name: 'Review', exact: true }).click()
  const review = sheetOf(a, 'Review the resignation')
  await shot(a, 'review-dialog')
  // The Super Admin who reviews is not told by their own review, so the dialog does not say that it "tells the Super Admin": it says the approval is theirs.
  await expect(review.getByText('You are the Super Admin: the next step, the approval, is yours to give.', { exact: false })).toBeVisible()
  await expect(review).toContainText('Any other Super Admin is told in the app that it is ready; you are not.')
  await expect(review).not.toContainText('Reviewing tells the Super Admin')
  await review.getByLabel('Notes on the review (optional)').fill('Spoke with the manager, the handover is agreed.')
  await review.getByRole('button', { name: 'Mark it as reviewed' }).click()
  await expect(review).toBeHidden()
  await expect(a.locator('[data-sonner-toast]').filter({ hasText: `Reviewed ${CASE.A.no}. You are the Super Admin, so the approval is yours to give.` })).toBeVisible()
  await expect(sheet.getByText('You are the Super Admin: the approval and the confirmation of the last working day are yours to give.')).toBeVisible()
  await expect(sheet.getByText('It waits for the Super Admin to approve it', { exact: false })).toHaveCount(0)
  await expect(sheet.getByText('Reviewed', { exact: true }).first()).toBeVisible()
  // The server tells the Super Admins other than the reviewer (the reviewer's own bell holds nothing about it).
  const bell = ok(await call(admin(), 'GET', '/notifications')).items as { type?: string; body?: string }[]
  expect(bell.filter((n) => n.type === 'hrms.exit.review' && String(n.body || '').includes(CASE.A.no)), 'the reviewer is not told of their own review').toHaveLength(0)

  // HR reads the case again: the approval is not theirs.
  await h.goto(`/hrms/exits?exit=${CASE.A.id}`)
  const hsheet = sheetOf(h, CASE.A.no)
  // For HR it still waits for the Super Admin.
  await expect(hsheet.getByText('It waits for the Super Admin to approve it and confirm the last working day.')).toBeVisible()
  await expect(hsheet.getByText('You are the Super Admin', { exact: false })).toHaveCount(0)
  await expect(hsheet.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled()
  await expect(hsheet.getByText('Only the Super Admin approves a resignation.')).toBeVisible()
  const apiDenied = await call(hr(), 'POST', `/hrms/exits/${CASE.A.id}/approve`, {})
  expect(apiDenied.status).toBe(403)

  // The Super Admin approves: the last working day cannot be in the past; the proposed day is confirmed.
  await sheet.getByRole('button', { name: 'Approve', exact: true }).click()
  const approve = sheetOf(a, 'Approve the resignation')
  await approve.getByLabel('Confirmed last working day').fill(addDays(T.today, -1))
  await approve.getByRole('button', { name: 'Approve it' }).click()
  await expect(approve.getByText('The last working day cannot be before today')).toBeVisible()
  await approve.getByLabel('Confirmed last working day').fill(addDays(T.today, 28))
  await shot(a, 'approve-dialog')
  await approve.getByRole('button', { name: 'Approve it' }).click()
  await expect(approve).toBeHidden()
  await expect(sheet.getByText('Approved', { exact: true }).first()).toBeVisible()
  await expect(sheet.getByText('Confirmed last working day')).toBeVisible()
  await expect(sheet.getByText('Not confirmed yet')).toHaveCount(0)

  // HR: the waiver is the Super Admin's too.
  await hsheet.getByRole('button', { name: 'Read the case again (each reading is recorded)' }).click()
  await expect(hsheet.getByRole('button', { name: 'Waive the notice' })).toBeDisabled()
  await expect(hsheet.getByText('Only the Super Admin can waive the notice.')).toBeVisible()
  await expect(hsheet.getByText(/^Closing$/)).toBeVisible()
  await shot(h, 'case-approved-hr', { scroll: true })
  await hsheet.getByRole('button', { name: 'Close' }).last().click()
  await sheet.getByRole('button', { name: 'Close' }).last().click()
})

test('HR schedules the exit interview; a day in the past is refused', async () => {
  const { page } = hr()
  await page.goto('/hrms/exits/interviews')
  await expect(page.getByRole('heading', { name: 'Exit Interviews', level: 1 })).toBeVisible()
  const list = await call(hr(), 'GET', '/hrms/exits/interviews')
  const figures = page.getByRole('group', { name: 'Interview counts' })
  await expect(figure(figures, 'Not held yet')).toHaveText(String(list.data.counts.scheduled))
  await page.getByRole('button', { name: 'Schedule an interview' }).first().click()
  const form = sheetOf(page, 'Schedule the exit interview')
  await form.getByRole('button', { name: 'Schedule it' }).click()
  await expect(form.getByText('Choose the case')).toBeVisible()
  await form.getByLabel('Resignation for the interview', { exact: true }).fill(CASE.A.no)
  await form.getByRole('list', { name: /matching cases/ }).getByRole('button', { name: new RegExp(CASE.A.no) }).click()
  await form.getByLabel('Day and time (India time)').fill(`${addDays(T.today, -1)}T10:00`)
  await form.getByRole('button', { name: 'Schedule it' }).click()
  await expect(form.getByText('The interview cannot be scheduled in the past')).toBeVisible()
  await form.getByLabel('Day and time (India time)').fill(`${addDays(T.today, 1)}T10:00`)
  await shot(page, 'schedule-dialog')
  await form.getByRole('button', { name: 'Schedule it' }).click()

  // The interview opens in its panel, scheduled, held by the person who scheduled it.
  const sheet = sheetOf(page, `Exit interview: ${CASE.A.no}`)
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('Scheduled', { exact: true }).first()).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Move the interview' })).toBeVisible()
  await shot(page, 'interview-scheduled', { scroll: true })
  await sheet.getByRole('button', { name: 'Close' }).last().click()
  await expect(row(page, CASE.A.no)).toBeVisible()
  const now = await call(hr(), 'GET', '/hrms/exits/interviews')
  expect(now.data.counts.scheduled).toBe(list.data.counts.scheduled + 1)
  await expect(figure(figures, 'Not held yet')).toHaveText(String(now.data.counts.scheduled))
})

test('the Super Admin waives the notice: only an earlier day, with a reason', async () => {
  const a = admin().page
  await a.goto(`/hrms/exits?exit=${CASE.A.id}`)
  const sheet = sheetOf(a, CASE.A.no)
  await expect(sheet).toBeVisible()
  await sheet.getByRole('button', { name: 'Waive the notice' }).click()
  const waive = sheetOf(a, 'Waive the notice period')
  await waive.getByLabel('New last working day').fill(addDays(T.today, 29))
  await waive.getByRole('button', { name: 'Waive the notice' }).click()
  await expect(waive.getByText(/A waiver gives a day earlier than the current last working day/)).toBeVisible()
  await expect(waive.getByText('Say why the notice is waived')).toBeVisible()
  await waive.getByLabel('New last working day').fill(addDays(T.today, -1))
  await waive.getByRole('button', { name: 'Waive the notice' }).click()
  await expect(waive.getByText('The last working day cannot be before today')).toBeVisible()
  await waive.getByLabel('New last working day').fill(T.today)
  await waive.getByLabel('Why is the notice waived?').fill('The handover is done and the manager agreed to an early release.')
  await shot(a, 'waive-dialog')
  await waive.getByRole('button', { name: 'Waive the notice' }).click()
  await expect(waive).toBeHidden()
  await expect(sheet.getByText('Notice waived', { exact: true })).toBeVisible()
  await expect(sheet.getByText(/short of the notice period \(the notice was waived\)/)).toBeVisible()
  await expect(sheet.getByText(day(T.today)).first()).toBeVisible()
  const c = ok(await call(admin(), 'GET', `/hrms/exits/${CASE.A.id}`))
  expect(c.lastWorkingDay).toBe(T.today)
  expect(c.notice.waived).toBe(true)
  await sheet.getByRole('button', { name: 'Close' }).last().click()
})

test('Notice Period Tracking shows the server\'s counts, and its tabs and filters equal the list', async () => {
  const { page } = hr()
  await page.goto('/hrms/exits/notice')
  await expect(page.getByRole('heading', { name: 'Notice Period Tracking', level: 1 })).toBeVisible()
  const api = ok(await call(hr(), 'GET', '/hrms/exits/notice')).counts as Record<string, number>
  const figures = page.getByRole('group', { name: 'Notice counts' })
  await expect(figure(figures, 'Open cases')).toHaveText(String(api.open))
  await expect(figure(figures, 'Serving notice')).toHaveText(String(api.serving))
  await expect(figure(figures, 'Last working day today')).toHaveText(String(api.lastDay))
  await expect(figure(figures, 'Past the last working day')).toHaveText(String(api.overdue))
  // Each tab's number is the number of records its list holds.
  await expect(page.getByText(records(api.open)).first()).toBeVisible()
  await page.getByRole('tab', { name: new RegExp(`^Last working day today \\(${api.lastDay}\\)`) }).click()
  await expect(page.getByText(records(api.lastDay)).first()).toBeVisible()
  await expect(row(page, CASE.A.no)).toBeVisible()
  await expect(page.locator('tbody tr')).toHaveCount(api.lastDay)
  await shot(page, 'notice-today')
  await page.getByRole('tab', { name: new RegExp(`^Serving notice \\(${api.serving}\\)`) }).click()
  await expect(page.getByText(records(api.serving)).first()).toBeVisible()
  await expect(page.locator('tbody tr')).toHaveCount(api.serving)
  await page.getByRole('tab', { name: new RegExp(`^Open \\(${api.open}\\)`) }).click()
  // The window filter equals the server's own list for it.
  await page.getByRole('combobox', { name: 'Last working day' }).selectOption('7')
  const week = await call(hr(), 'GET', '/hrms/exits/notice?endingWithin=7')
  await expect(page.getByText(records(week.meta.total)).first()).toBeVisible()
  await expect(page.locator('tbody tr')).toHaveCount(week.meta.total)
  await page.getByRole('combobox', { name: 'Last working day' }).selectOption('')
  // A search finds the case by its number, and a case open from a row shows its panel.
  await page.getByLabel('Search the notice list').fill(CASE.A.no)
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await row(page, CASE.A.no).click()
  await expect(sheetOf(page, CASE.A.no)).toBeVisible()
  await shot(page, 'notice-case-panel', { scroll: true })
  await sheetOf(page, CASE.A.no).getByRole('button', { name: 'Close' }).last().click()
})

test('the handover: two leads ticked, then all of them, then a stale list that moves nothing', async () => {
  const { page } = hr()
  await page.goto(`/hrms/exits/clearance?case=${CASE.A.id}`)
  const clr = sheetOf(page, `Clearance: ${CASE.A.no}`)
  await expect(clr).toBeVisible()
  const start = await progress(clr)
  const card = clr.getByRole('listitem').filter({ has: page.getByText('Work and project handover', { exact: true }) })
  await card.getByRole('button', { name: 'Open the handover' }).click()
  const hand = clr.getByRole('group', { name: 'Hand over what this person holds' })
  await expect(hand.getByRole('radio', { name: 'Leads (4)' })).toBeVisible()
  await expect(hand.getByRole('button', { name: /^Give / })).toBeVisible()
  // Nothing is given without a colleague and a choice.
  await hand.getByRole('button', { name: /^Give / }).click()
  await expect(hand.getByText('Choose the colleague who takes them over')).toBeVisible()
  const boxes = hand.getByRole('list', { name: 'Leads' }).getByRole('checkbox')
  await expect(boxes).toHaveCount(4)
  await boxes.nth(0).check()
  await boxes.nth(1).check()
  await expect(hand.getByRole('radio', { name: 'The ones I tick (2)' })).toBeChecked()
  await hand.getByLabel('Colleague who takes over', { exact: true }).fill(RECEIVER.name)
  await hand.getByRole('list', { name: /matching people/ }).getByRole('button', { name: new RegExp(RECEIVER.name) }).click()
  await shot(page, 'handover-ticked', { scroll: true })
  await hand.getByRole('button', { name: new RegExp(`^Give the 2 ticked to ${RECEIVER.name}`) }).click()
  const ask = sheetOf(page, new RegExp(`^Give 2 open leads to ${RECEIVER.name}\\?`))
  await expect(ask).toBeVisible()
  await ask.getByRole('button', { name: 'Yes, give them' }).click()
  await expect(hand.getByText(new RegExp(`^2 open leads given to ${RECEIVER.name}, who is told once in the app\\. Nothing is emailed or texted\\.`))).toBeVisible()
  await expect(hand.getByRole('radio', { name: 'Leads (2)' })).toBeVisible()
  await expect(hand.getByRole('list', { name: 'Leads' }).getByRole('checkbox')).toHaveCount(2)
  expect(ok(await call(admin(), 'GET', `/hrms/exits/${CASE.A.id}/handover?kind=leads&limit=1`)).counts.leads).toBe(2)

  // All the rest in one step.
  await hand.getByRole('radio', { name: 'All 2' }).click()
  // In this mode every row is taken, so no row offers a box (a ticked-looking box that does nothing): it says "All selected" in words.
  await expect(hand.getByRole('list', { name: 'Leads' }).getByRole('checkbox')).toHaveCount(0)
  await expect(hand.getByRole('status').filter({ hasText: 'All selected: all 2 open leads' })).toBeVisible()
  await expect(hand.getByRole('list', { name: 'Leads' }).locator('[data-all-selected]')).toHaveCount(2)
  await shot(page, 'handover-all-selected', { scroll: true })
  await hand.getByRole('button', { name: new RegExp(`^Give all 2 to ${RECEIVER.name}`) }).click()
  await sheetOf(page, new RegExp(`^Give 2 open leads to ${RECEIVER.name}\\?`)).getByRole('button', { name: 'Yes, give them' }).click()
  await expect(hand.getByRole('radio', { name: 'Leads (0)' })).toBeVisible()
  await expect(hand.getByText(/holds no open leads now\./)).toBeVisible()

  // The to-do: ticked in the list, then moved by someone else before the button is pressed: nothing is moved, and it is not an error.
  await hand.getByRole('radio', { name: 'To-dos (1)' }).click()
  const todos = hand.getByRole('list', { name: 'To-dos' }).getByRole('checkbox')
  await expect(todos).toHaveCount(1)
  await todos.nth(0).check()
  const rows = ok(await call(admin(), 'GET', `/hrms/exits/${CASE.A.id}/handover?kind=tasks&limit=10`)).rows as { id: string }[]
  expect(rows).toHaveLength(1)
  const moved = ok(await call(admin(), 'POST', `/hrms/exits/${CASE.A.id}/handover/reassign`, { kind: 'tasks', ids: [rows[0].id], toUserId: RECEIVER.id }))
  expect(moved.moved).toBe(1)
  await hand.getByRole('button', { name: new RegExp(`^Give the 1 ticked to ${RECEIVER.name}`) }).click()
  await sheetOf(page, new RegExp(`^Give 1 open to-do to ${RECEIVER.name}\\?`)).getByRole('button', { name: 'Yes, give them' }).click()
  await expect(hand.getByText(/^Nothing was moved:/)).toBeVisible()
  await expect(hand.getByRole('radio', { name: 'To-dos (0)' })).toBeVisible()

  // The two handover items clear themselves, and the counted progress moved with them.
  await expect(card.getByText('Cleared by itself')).toBeVisible()
  await page.goto(`/hrms/exits/clearance?case=${CASE.A.id}`)
  const later = await progress(sheetOf(page, `Clearance: ${CASE.A.no}`))
  expect(later.done).toBe(start.done + 1)
  const sp = await serverProgress(CASE.A.id)
  expect(later.text).toBe(`${sp.completed} of ${sp.total} completed, ${sp.percent}%`)
})

test('HR works the clearance items by hand: cleared with evidence, waived and not applicable need a reason', async () => {
  const { page, ctx } = hr()
  const evidence: string[] = []
  page.on('request', (r) => { if (/\/hrms\/exits\/[a-f0-9]{24}\/files\/[a-f0-9]{24}/.test(r.url())) evidence.push(r.url()) })
  await page.goto(`/hrms/exits/clearance?case=${CASE.A.id}`)
  const clr = sheetOf(page, `Clearance: ${CASE.A.no}`)
  await expect(clr).toBeVisible()
  const start = await progress(clr)
  const item = (label: string) => clr.getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) })

  // Cleared, with a paper of evidence.
  await clr.getByRole('button', { name: 'Update Pending expense claims' }).click()
  const d1 = sheetOf(page, 'Pending expense claims')
  await expect(d1.getByRole('button', { name: 'Save' })).toBeDisabled()
  await d1.getByLabel('Change the status').selectOption({ label: 'Cleared' })
  await d1.getByLabel('Evidence (optional)', { exact: true }).setInputFiles({ name: 'claims-statement.pdf', mimeType: 'application/pdf', buffer: PDF })
  await expect(d1.getByRole('list', { name: 'Evidence (optional): the files' }).getByText('claims-statement.pdf')).toBeVisible()
  await shot(page, 'item-dialog', { scroll: true })
  await d1.getByRole('button', { name: 'Save' }).click()
  await expect(d1).toBeHidden()
  await expect(item('Pending expense claims').getByText('Cleared', { exact: true })).toBeVisible()
  // The evidence opens only when pressed.
  expect(evidence).toHaveLength(0)
  await openInTab(ctx, () => clr.getByRole('list', { name: 'Evidence for Pending expense claims' }).getByRole('button', { name: 'Open claims-statement.pdf' }).click())
  expect(evidence).toHaveLength(1)

  // Waived: a reason is needed, said beside the box before anything is sent.
  await clr.getByRole('button', { name: 'Update Software and account access revoked' }).click()
  const d2 = sheetOf(page, 'Software and account access revoked')
  await d2.getByLabel('Change the status').selectOption({ label: 'Waived' })
  await d2.getByRole('button', { name: 'Save' }).click()
  await expect(d2.getByText('Say why it is waived')).toBeVisible()
  await d2.getByLabel('Why is it waived?').fill('The accounts are closed when the exit is completed.')
  await d2.getByRole('button', { name: 'Save' }).click()
  await expect(d2).toBeHidden()
  await expect(item('Software and account access revoked').getByText('Waived', { exact: true })).toBeVisible()

  // Not applicable.
  await clr.getByRole('button', { name: 'Update Financial clearance' }).click()
  const d3 = sheetOf(page, 'Financial clearance')
  await d3.getByLabel('Change the status').selectOption({ label: 'Not applicable' })
  await d3.getByRole('button', { name: 'Save' }).click()
  await expect(d3.getByText('Say why it is not applicable')).toBeVisible()
  await d3.getByLabel('Why is it not applicable?').fill('No advance or due was ever taken.')
  await d3.getByRole('button', { name: 'Save' }).click()
  await expect(d3).toBeHidden()
  await expect(item('Financial clearance').getByText('Not applicable', { exact: true })).toBeVisible()

  // Only the interview is left; the counted progress is the server's and equals its arithmetic.
  const now = await progress(clr)
  expect(now.done).toBe(start.done + 3)
  expect(now.total).toBe(10)
  const sp = await serverProgress(CASE.A.id)
  expect(now.text).toBe(`${sp.completed} of ${sp.total} completed, ${sp.percent}%`)
  await shot(page, 'clearance-sheet', { scroll: true })
  await clr.getByRole('button', { name: 'Close' }).last().click()

  // The clearance pages agree with it.
  await page.goto('/hrms/exits/clearance')
  await expect(page.getByRole('heading', { name: 'Exit Clearance', level: 1 })).toBeVisible()
  const api = await call(hr(), 'GET', '/hrms/exits/clearance')
  const figures = page.getByRole('group', { name: 'Clearance counts' })
  await expect(figure(figures, 'Items still pending')).toHaveText(String(api.data.counts.pending))
  await expect(figure(figures, 'Cases with something pending')).toHaveText(String(api.data.counts.cases))
  await expect(page.getByText(records(api.meta.total)).first()).toBeVisible()
  await page.getByLabel('Search the pending items').fill(CASE.A.no)
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(row(page, CASE.A.no)).toContainText('Exit interview completed')
  await shot(page, 'clearance-pending')
  await page.getByRole('tab', { name: 'Progress by case' }).click()
  await page.getByLabel('Search the cases').fill(CASE.A.no)
  await expect(row(page, CASE.A.no)).toContainText(now.text)
  await row(page, CASE.A.no).click()
  expect((await progress(sheetOf(page, `Clearance: ${CASE.A.no}`))).text).toBe(now.text)
  await sheetOf(page, `Clearance: ${CASE.A.no}`).getByRole('button', { name: 'Close' }).last().click()

  // The case panel shows the same ten items and the same numbers.
  await page.goto(`/hrms/exits?exit=${CASE.A.id}`)
  const panel = sheetOf(page, CASE.A.no)
  expect((await progress(panel)).text).toBe(now.text)
  await expect(panel.getByRole('list', { name: 'The ten clearance items' }).getByRole('listitem')).toHaveCount(10)
  await expect(panel.getByRole('link', { name: 'Open the clearance of this case' })).toHaveAttribute('href', `/hrms/exits/clearance?case=${CASE.A.id}`)
})

test('an asset item cannot be cleared by hand while an asset is held', async () => {
  const { page } = hr()
  await page.goto(`/hrms/exits/clearance?case=${CASE.C.id}`)
  const clr = sheetOf(page, `Clearance: ${CASE.C.no}`)
  await expect(clr).toBeVisible()
  const laptop = clr.getByRole('listitem').filter({ has: page.getByText('Laptop returned', { exact: true }) })
  await expect(laptop.getByText('Still held (1)')).toBeVisible()
  await expect(laptop.getByRole('list', { name: 'Assets still held' })).toContainText('Latitude E2E')
  await expect(laptop.getByText('It cannot be cleared by hand while they are held.')).toBeVisible()
  // The register never shows what was paid for an asset here: this is not an amount to recover.
  await expect(clr).not.toContainText('₹')
  await expect(clr).not.toContainText(/\b(Rs\.?|INR)\s*\d|\d\s*paise/i)
  await clr.getByRole('button', { name: 'Update Laptop returned' }).click()
  const dlg = sheetOf(page, 'Laptop returned')
  await expect(dlg.getByText('Still held', { exact: true })).toBeVisible()
  await expect(dlg.getByLabel('Change the status')).toHaveCount(0)
  await shot(page, 'item-held-asset')
  await dlg.getByRole('button', { name: 'Cancel' }).click()
  const refused = await call(hr(), 'PUT', `/hrms/exits/${CASE.C.id}/clearance/laptop_returned`, { status: 'not_applicable', reason: 'Not needed any more' })
  expect(refused.status).toBeGreaterThanOrEqual(400)
  expect(refused.status).toBeLessThan(500)
  // A waiver is only for something LOST: while the laptop is held the server refuses it, and the dialog does not offer it.
  const waived = await call(hr(), 'PUT', `/hrms/exits/${CASE.C.id}/clearance/laptop_returned`, { status: 'waived', reason: 'Not needed any more' })
  expect(waived.status).toBeGreaterThanOrEqual(400)
  expect(waived.status).toBeLessThan(500)
  const cleared = await call(hr(), 'PUT', `/hrms/exits/${CASE.C.id}/clearance/laptop_returned`, { status: 'cleared' })
  expect(cleared.status).toBeGreaterThanOrEqual(400)
  expect(cleared.status).toBeLessThan(500)
  await clr.getByRole('button', { name: 'Close' }).last().click()
})

test('letters are refused until the clearance is complete, and the page says what is missing', async () => {
  const { page } = hr()
  await page.goto('/hrms/exits/letters')
  await expect(page.getByRole('heading', { name: 'Relieving & Experience Letters', level: 1 })).toBeVisible()
  await page.getByLabel('Search the cases').fill(CASE.A.no)
  await expect(row(page, CASE.A.no)).toBeVisible()
  await shot(page, 'letters-list')
  await row(page, CASE.A.no).click()
  const sheet = sheetOf(page, `Letters: ${CASE.A.no}`)
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('Letters cannot be made yet')).toBeVisible()
  await expect(sheet.getByRole('list', { name: 'What is not done yet' })).toContainText('Clearance: Exit interview completed')
  await expect(sheet.getByRole('button', { name: 'Make the relieving letter' })).toBeDisabled()
  await expect(sheet.getByRole('button', { name: 'Make the experience certificate' })).toBeDisabled()
  await expect(sheet.getByRole('link', { name: 'Open the clearance' })).toHaveAttribute('href', `/hrms/exits/clearance?case=${CASE.A.id}`)
  await shot(page, 'letters-blocked', { scroll: true })
  await sheet.getByRole('button', { name: 'Close' }).last().click()
  // The server refuses the same, with what is missing, in a list.
  const refused = await call(hr(), 'POST', `/hrms/exits/${CASE.A.id}/letters`, { type: 'relieving_letter' })
  expect(refused.status).toBe(409)
  expect(refused.error?.code).toBe('EXIT_NOT_READY')
  expect(((refused.error?.details?.missing ?? []) as unknown[]).length).toBeGreaterThan(0)
  // And for a case that is not approved yet.
  const early = await call(hr(), 'POST', `/hrms/exits/${CASE.C.id}/letters`, { type: 'experience_certificate' })
  expect(early.status).toBe(409)
  expect(early.error?.code).toBe('EXIT_NOT_READY')
})

test('the exit interview is completed: a finished one cannot be emptied, and the private notes open only when asked', async () => {
  const { page } = hr()
  const puts: string[] = []
  const noteReads: string[] = []
  page.on('request', (r) => {
    if (/\/hrms\/exits\/[a-f0-9]{24}\/interview/.test(r.url())) {
      if (r.method() === 'PUT') puts.push(r.url())
      if (r.url().includes('include=notes')) noteReads.push(r.url())
    }
  })
  await page.goto(`/hrms/exits/interviews?case=${CASE.A.id}`)
  const sheet = sheetOf(page, `Exit interview: ${CASE.A.no}`)
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('Confidential', { exact: true })).toBeVisible()
  await expect(sheet.getByText('Nothing has changed since the last save.')).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()

  // Completing needs the day, the reason and the answer on hiring them again: said beside the boxes, with no request.
  await sheet.getByLabel('Day the interview was held').fill(T.today)
  await sheet.getByRole('button', { name: 'Complete the interview' }).click()
  await expect(sheet.getByText('Write the reason for leaving as they gave it')).toBeVisible()
  await expect(sheet.getByText('Choose whether they could be hired again')).toBeVisible()
  expect(puts).toHaveLength(0)
  await sheet.getByLabel('Reason for leaving, as they gave it').fill('A better offer with a shorter travel.')
  await sheet.getByLabel('Their experience of working here').fill('Good team, long travel.')
  await sheet.getByLabel('Could they be hired again?').selectOption({ label: 'Yes' })

  // The private notes are not sent until asked for, and asked again each time.
  expect(noteReads).toHaveLength(0)
  await sheet.getByRole('button', { name: 'Show the private notes (recorded again)' }).click()
  await expect(sheet.getByRole('textbox', { name: 'Private notes' })).toBeVisible()
  expect(noteReads).toHaveLength(1)
  const secret = 'Worried about the late rota'
  await sheet.getByRole('textbox', { name: 'Private notes' }).fill(secret)
  await shot(page, 'interview-form', { scroll: true })
  const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && /\/hrms\/exits\/[a-f0-9]{24}\/interview/.test(r.url()))
  await sheet.getByRole('button', { name: 'Complete the interview' }).click()
  const answer = await saved
  expect(answer.ok()).toBeTruthy()
  // The answer holds the status, never the words.
  const text = await answer.text()
  expect(text).not.toContain('better offer')
  expect(text).not.toContain(secret)
  await expect(sheet.getByText('Completed', { exact: true }).first()).toBeVisible()
  await expect(sheet.getByText(/The interview is completed\. Its day, the reason for leaving and the rehire answer must stay filled in/)).toBeVisible()

  // A completed interview cannot be emptied: the form says so without asking, and so does the server.
  const sent = puts.length
  await sheet.getByLabel('Reason for leaving, as they gave it').fill('')
  await sheet.getByRole('button', { name: 'Save the changes' }).click()
  await expect(sheet.getByText('Write the reason for leaving as they gave it')).toBeVisible()
  expect(puts).toHaveLength(sent)
  const refused = await call(hr(), 'PUT', `/hrms/exits/${CASE.A.id}/interview`, { reasonForLeaving: '' })
  expect(refused.status).toBe(422)
  // The read without the private notes never holds them.
  const read = ok(await call(hr(), 'GET', `/hrms/exits/${CASE.A.id}/interview`))
  expect(JSON.stringify(read)).not.toContain(secret)
  await sheet.getByRole('button', { name: 'Close' }).last().click()

  // The clearance is complete now: the counted progress is ten of ten.
  const sp = await serverProgress(CASE.A.id)
  expect(sp.completed).toBe(10)
  expect(sp.percent).toBe(100)
})

test('the letters are made as drafts, approved and released by another person; the exit is completed and the sign-in is switched off', async ({ browser }) => {
  const { page, ctx } = hr()
  // The two standard templates, approved; who signs the letters (the error is shown first when nobody is set).
  await call(admin(), 'POST', '/hrms/templates/defaults', {})
  const templates = ok(await call(admin(), 'GET', '/hrms/templates')).items as { id: string; type: string; status: string }[]
  for (const t of templates.filter((x) => ['relieving_letter', 'experience_certificate'].includes(x.type) && x.status === 'draft')) ok(await call(admin(), 'POST', `/hrms/templates/${t.id}/approve`, {}))
  const signatoryMissing = !ok(await call(admin(), 'GET', '/hrms/letters/settings')).signatoryName
  // The settlement, when that phase is there: letters and closing wait for its payment.
  const settlement = ok(await call(admin(), 'GET', `/hrms/exits/${CASE.A.id}`)).settlement as { registered: boolean }
  if (settlement.registered) await paySettlement(CASE.A.id)

  await page.goto(`/hrms/exits/letters?case=${CASE.A.id}`)
  const sheet = sheetOf(page, `Letters: ${CASE.A.no}`)
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('Letters cannot be made yet')).toHaveCount(0)
  const card = (label: string) => sheet.getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) })
  await sheet.getByRole('button', { name: 'Make the relieving letter' }).click()
  const dlg = sheetOf(page, 'Make the relieving letter')
  if (await dlg.getByLabel('Template').count()) await dlg.getByLabel('Template').selectOption({ index: 1 })
  if (signatoryMissing) {
    expected = new Set([409])
    try {
      await dlg.getByRole('button', { name: 'Make the draft' }).click()
      await expect(dlg.getByText('Some details are missing')).toBeVisible()
      await expect(dlg.getByRole('list', { name: 'What is missing' })).toContainText(/sign/i)
      await shot(page, 'letter-missing')
    } finally {
      expected = new Set()
    }
    ok(await call(admin(), 'PUT', '/hrms/letters/settings', { signatoryName: 'Harini Gopal', signatoryTitle: 'HR Manager' }))
  }
  await shot(page, 'letter-dialog')
  await dlg.getByRole('button', { name: 'Make the draft' }).click()
  await expect(dlg).toBeHidden()
  await expect(card('Relieving letter').getByText('Draft', { exact: true })).toBeVisible()
  await expect(card('Relieving letter').getByText(/^Reference /)).toBeVisible()
  await sheet.getByRole('button', { name: 'Make the experience certificate' }).click()
  const dlg2 = sheetOf(page, 'Make the experience certificate')
  if (await dlg2.getByLabel('Template').count()) await dlg2.getByLabel('Template').selectOption({ index: 1 })
  await dlg2.getByRole('button', { name: 'Make the draft' }).click()
  await expect(dlg2).toBeHidden()
  await expect(card('Experience certificate').getByText('Draft', { exact: true })).toBeVisible()
  // A letter already made is not made twice.
  await expect(sheet.getByRole('button', { name: /^Make the / })).toHaveCount(0)
  await expect(card('Relieving letter').getByRole('link', { name: 'Approve and release it in Employee documents' })).toHaveAttribute('href', /\/hrms\/documents\?doc=[a-f0-9]{24}$/)
  await shot(page, 'letters-made', { scroll: true })
  await sheet.getByRole('button', { name: 'Close' }).last().click()

  // The exit is not complete while the letters are drafts: the server says so and lists them.
  const blocked = await call(hr(), 'POST', `/hrms/exits/${CASE.A.id}/complete`, {})
  expect(blocked.status).toBe(409)
  expect(blocked.error?.code).toBe('EXIT_NOT_READY')
  expect(JSON.stringify(blocked.error?.details?.missing)).toContain('letters')

  // Another person approves and releases each; the leaver's case then shows them released.
  const made = ok(await call(admin(), 'GET', `/hrms/exits/${CASE.A.id}`)).letters as Record<string, { documentId: string }>
  const opens: string[] = []
  page.on('request', (r) => { if (/\/hrms\/documents\/[a-f0-9]{24}\/open/.test(r.url())) opens.push(r.url()) })
  for (const t of ['relieving_letter', 'experience_certificate']) {
    ok(await call(admin(), 'POST', `/hrms/documents/${made[t].documentId}/approve`, {}))
    ok(await call(admin(), 'POST', `/hrms/documents/${made[t].documentId}/release`, {}))
  }
  await page.goto(`/hrms/exits/letters?case=${CASE.A.id}`)
  await expect(sheet).toBeVisible()
  await expect(card('Relieving letter').getByText('Released', { exact: true })).toBeVisible()
  await expect(card('Experience certificate').getByText('Released', { exact: true })).toBeVisible()
  await expect(sheet.getByText('Both letters are released.')).toBeVisible()
  expect(opens).toHaveLength(0)
  const [tab] = await Promise.all([ctx.waitForEvent('page'), card('Relieving letter').getByRole('button', { name: 'Open the relieving letter' }).click()])
  await expect.poll(() => opens.length).toBe(1)
  await tab.close()
  await sheet.getByRole('button', { name: 'Close' }).last().click()

  // HR completes the exit: a question with the name asks first, then the sign-in is switched off.
  await page.goto(`/hrms/exits?exit=${CASE.A.id}`)
  const panel = sheetOf(page, CASE.A.no)
  await expect(panel.getByText('Everything is done')).toBeVisible()
  await panel.getByRole('button', { name: /^Complete the exit/ }).click()
  const complete = sheetOf(page, 'Complete the exit')
  await expect(complete.getByText('This switches off the sign-in')).toBeVisible()
  await shot(page, 'complete-dialog')
  await complete.getByRole('button', { name: 'Complete the exit and switch off sign-in' }).click()
  const ask = sheetOf(page, new RegExp(`^Switch off .*'s sign-in and complete ${CASE.A.no}\\?`))
  await expect(ask).toBeVisible()
  await expect(ask).toContainText(A.name)
  await ask.getByRole('button', { name: 'Yes, complete the exit' }).click()
  await expect(panel.getByText('The exit is completed')).toBeVisible({ timeout: 15_000 })
  await expect(panel.getByText('Sign-in switched off', { exact: true })).toBeVisible()
  await expect(panel.getByText(/Sign-in is disabled: the person is signed out everywhere/)).toBeVisible()
  await shot(page, 'case-completed', { scroll: true })
  await panel.getByRole('button', { name: 'Close' }).last().click()

  // The sign-in is off (when the person had one made for this run); the lists count the case as completed.
  if (A.made) {
    const fresh = await browser.newContext()
    try {
      const login = await fresh.request.post('/api/v1/auth/login', { data: { email: A.email, password: PASSWORD } })
      expect(login.ok(), 'a completed exit cannot sign in').toBeFalsy()
    } finally {
      await fresh.close()
    }
  }
  const all = await counts()
  await page.goto('/hrms/exits?status=completed')
  await expect(page.getByRole('tab', { name: new RegExp(`^Completed \\(${all.completed}\\)`) })).toBeVisible()
  await expect(row(page, CASE.A.no)).toBeVisible()
  await page.goto('/hrms/exits/notice?state=completed')
  await expect(row(page, CASE.A.no)).toBeVisible()
})

test('HR withdraws a resignation: the reason is needed, and nothing else changes', async () => {
  const { page } = hr()
  await page.goto(`/hrms/exits?exit=${CASE.B.id}`)
  const sheet = sheetOf(page, CASE.B.no)
  await expect(sheet).toBeVisible()
  await sheet.getByRole('button', { name: 'Withdraw' }).click()
  const dlg = sheetOf(page, 'Withdraw the resignation')
  await dlg.getByRole('button', { name: 'Withdraw it' }).click()
  await expect(dlg.getByText('Say why the resignation is withdrawn')).toBeVisible()
  await dlg.getByLabel('Why is it withdrawn?').fill('They decided to stay after talking to the manager.')
  await shot(page, 'withdraw-dialog')
  await dlg.getByRole('button', { name: 'Withdraw it' }).click()
  await expect(dlg).toBeHidden()
  await expect(sheet.getByText('Withdrawn', { exact: true }).first()).toBeVisible()
  await expect(sheet.getByText('The resignation was withdrawn, so there is nothing to close. No account was changed.')).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Withdraw' })).toHaveCount(0)
  await sheet.getByRole('button', { name: 'Close' }).last().click()
  const all = await counts()
  await page.goto('/hrms/exits?status=withdrawn')
  await expect(page.getByRole('tab', { name: new RegExp(`^Withdrawn \\(${all.withdrawn}\\)`) })).toBeVisible()
  await expect(row(page, CASE.B.no)).toBeVisible()
  // The person is free to resign again: the open-case rule no longer stops them.
  const again = await call(admin(), 'POST', '/hrms/exits', { userId: B.id, receivedOn: T.today, resignationDate: T.today, proposedLastDay: addDays(T.today, 30), reasonCategory: 'family' })
  expect(again.status).toBe(201)
  ok(await call(admin(), 'POST', `/hrms/exits/${again.data.id}/withdraw`, { reason: 'Recorded by mistake, so it is withdrawn.' }))
})

test('the Super Admin closes an exit before everything is done; HR cannot', async ({ browser }) => {
  CASE.D = await mk(admin(), D, { resignationDate: addDays(T.today, -3), receivedOn: addDays(T.today, -3), proposedLastDay: T.today })
  ok(await call(admin(), 'POST', `/hrms/exits/${CASE.D.id}/review`, {}))
  ok(await call(admin(), 'POST', `/hrms/exits/${CASE.D.id}/approve`, {}))
  const h = hr().page
  const a = admin().page

  // HR sees what is not done, and the button stays off: only the Super Admin closes over it.
  await h.goto(`/hrms/exits?exit=${CASE.D.id}`)
  const hsheet = sheetOf(h, CASE.D.no)
  await expect(hsheet.getByText(/^Not everything is done yet \(\d+\)/)).toBeVisible()
  await expect(hsheet.getByText('Only the Super Admin can close an exit before everything is done.')).toBeVisible()
  await expect(hsheet.getByRole('button', { name: /^Complete the exit/ })).toBeDisabled()
  const denied = await call(hr(), 'POST', `/hrms/exits/${CASE.D.id}/complete`, { force: true, forceReason: 'Closing it anyway' })
  expect([403, 409]).toContain(denied.status)
  await hsheet.getByRole('button', { name: 'Close' }).last().click()

  await a.goto(`/hrms/exits?exit=${CASE.D.id}`)
  const sheet = sheetOf(a, CASE.D.no)
  await expect(sheet.getByText('As the Super Admin you can close it anyway, with a reason that is written into the history.')).toBeVisible()
  await sheet.getByRole('button', { name: /^Complete the exit/ }).click()
  const dlg = sheetOf(a, 'Complete the exit')
  const go = dlg.getByRole('button', { name: 'Complete the exit and switch off sign-in' })
  await expect(go).toBeDisabled()
  await dlg.getByRole('checkbox', { name: 'Close it anyway, as the Super Admin' }).check()
  await expect(go).toBeEnabled()
  await dlg.getByLabel('Why is it closed before everything is done?').fill('abc')
  await go.click()
  await expect(dlg.getByText('Say in writing why this is closed before everything is done')).toBeVisible()
  const reason = 'The person left without notice; the rest is settled by hand.'
  await dlg.getByLabel('Why is it closed before everything is done?').fill(reason)
  await shot(a, 'complete-early-dialog', { scroll: true })
  await go.click()
  const ask = sheetOf(a, new RegExp(`^Switch off .*'s sign-in and complete ${CASE.D.no}\\?`))
  await expect(ask).toContainText(/closed before everything is done \(\d+ things? gone past\)/)
  await ask.getByRole('button', { name: 'Yes, complete the exit' }).click()
  await expect(sheet.getByText('The exit is completed')).toBeVisible({ timeout: 15_000 })
  await expect(sheet.getByText('Closed before everything was done', { exact: true })).toBeVisible()
  await expect(sheet.getByText(reason, { exact: false })).toBeVisible()
  await shot(a, 'case-closed-early', { scroll: true })
  await sheet.getByRole('button', { name: 'Close' }).last().click()
  if (D.made) {
    const fresh = await browser.newContext()
    try {
      const login = await fresh.request.post('/api/v1/auth/login', { data: { email: D.email, password: PASSWORD } })
      expect(login.ok(), 'a completed exit cannot sign in').toBeFalsy()
    } finally {
      await fresh.close()
    }
  }
})

test('the HR landing page carries the Exit Management tile, with the server\'s numbers', async () => {
  const { page } = hr()
  await page.goto('/hrms')
  const tile = page.getByRole('link', { name: 'Exit Management: open' })
  await expect(tile).toBeVisible()
  const c = await counts()
  await expect(tile.getByText('Open resignations', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(String(c.open))
  await expect(tile.getByText('Waiting for review', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(String(c.recorded))
  await expect(tile.getByText('Waiting for approval', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(String(c.under_review))
  await expect(tile.getByText('Serving notice', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(String(c.approved))
  await shot(page, 'hr-home')
  await tile.click()
  await expect(page).toHaveURL(/\/hrms\/exits$/)
})

test('an HR person who is leaving cannot see their own case: it is missing from every list and not found by its link', async ({ browser }) => {
  test.skip(!HR2, 'The plan has no free seat for a second HR login')
  const leaver = HR2!
  CASE.HR2 = await mk(admin(), leaver, { reasonCategory: 'other', reasonText: 'Moving to another city', resignationDate: T.today, receivedOn: T.today, proposedLastDay: addDays(T.today, 14) })
  who.hr2 = await person(browser, leaver.email)
  const c = await counts()
  const { page } = who.hr2
  const seen = await call(who.hr2, 'GET', '/hrms/exits?limit=1')
  expect(seen.data.counts.all).toBe(c.all - 1)
  expect(seen.data.counts.open).toBe(c.open - 1)
  const notice = await call(who.hr2, 'GET', '/hrms/exits/notice')
  const noticeAll = ok(await call(admin(), 'GET', '/hrms/exits/notice')).counts.open
  expect(notice.data.counts.open).toBe(noticeAll - 1)
  // Everyone else (the Super Admin, the other HR person) sees it.
  const theirs = ok(await call(admin(), 'GET', `/hrms/exits?q=${encodeURIComponent(CASE.HR2.no)}`)).items as unknown[]
  expect(theirs).toHaveLength(1)
  expect(ok(await call(hr(), 'GET', `/hrms/exits?q=${encodeURIComponent(CASE.HR2.no)}`)).items).toHaveLength(1)
  expect((await call(who.hr2, 'GET', `/hrms/exits?q=${encodeURIComponent(CASE.HR2.no)}`)).data.items).toHaveLength(0)

  await page.goto('/hrms/exits')
  const figures = page.getByRole('group', { name: 'Resignation counts' })
  await expect(figure(figures, 'Open cases')).toHaveText(String(c.open - 1))
  await expect(page.getByRole('tab', { name: `All (${c.all - 1})` })).toBeVisible()
  await page.getByLabel('Search the resignations').fill(CASE.HR2.no)
  await expect(page.getByText('No resignation matches')).toBeVisible()
  await expect(page.getByText(CASE.HR2.no)).toHaveCount(0)
  await page.getByLabel('Search the resignations').fill('')

  // Its link shows "not found", with no hint that a case exists.
  expected = new Set([404])
  try {
    await page.goto(`/hrms/exits?exit=${CASE.HR2.id}`)
    const sheet = sheetOf(page, 'Resignation case')
    await expect(sheet.getByText('Case not found')).toBeVisible()
    await expect(sheet.getByText('There is no such case. Check the link, or choose one from the list.')).toBeVisible()
    await expect(page.getByText(CASE.HR2.no)).toHaveCount(0)
    await shot(page, 'case-not-found')
    expect((await call(who.hr2, 'GET', `/hrms/exits/${CASE.HR2.id}`)).status).toBe(404)
    expect((await call(who.hr2, 'POST', `/hrms/exits/${CASE.HR2.id}/notes`, { text: 'hello there' })).status).toBe(404)
  } finally {
    expected = new Set()
  }
})

test('a manager, Finance, an ordinary employee and a partner login cannot open any exit page and make no exit request', async ({ browser }) => {
  for (const [email, label] of [['manager@demo.local', 'manager'], ['finance@demo.local', 'finance'], ['staff@demo.local', 'staff']] as const) {
    const w = await person(browser, email)
    who[label] = w
    for (const [path] of PAGES) {
      await w.page.goto(path)
      await expect(w.page.getByText('This page is for HR only'), `${label}: ${path}`).toBeVisible()
    }
    await w.page.goto(`/hrms/exits?exit=${CASE.A.id}`)
    await expect(w.page.getByText('This page is for HR only')).toBeVisible()
    await expect(menu(w.page).getByRole('group', { name: 'Exit Management' })).toHaveCount(0)
    for (const n of NAV) await expect(menu(w.page).getByRole('link', { name: new RegExp(`^${n}`) })).toHaveCount(0)
    expect(w.exits, `${label} made exit requests`).toEqual([])
    // The server refuses too.
    expect((await call(w, 'GET', '/hrms/exits')).status).toBe(403)
    expect((await call(w, 'GET', `/hrms/exits/${CASE.A.id}`)).status).toBe(403)
  }
  const vendor = await person(browser, 'vendor@demo.local')
  who.vendor = vendor
  for (const [path] of PAGES) {
    await vendor.page.goto(path)
    await expect(vendor.page, path).toHaveURL(/\/portal/)
  }
  expect(vendor.exits).toEqual([])
  expect((await call(vendor, 'GET', '/hrms/exits')).status).toBe(403)
})

test('every page and panel fits a phone: no sideways scroll, in the light and dark themes', async () => {
  const { page } = hr()
  await page.setViewportSize({ width: 390, height: 844 })
  try {
    for (const [path, heading] of PAGES) {
      await page.goto(path)
      await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible()
      await expect(page.locator('main').first()).toBeVisible()
      await page.waitForTimeout(700)
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} scrolls sideways`).toBeLessThanOrEqual(390)
      await targets(page, path)
    }
    // A case opens from a card on a phone.
    await page.goto('/hrms/exits')
    await page.getByRole('button', { name: new RegExp(`^${CASE.C.no},.*: open$`) }).click()
    const sheet = sheetOf(page, CASE.C.no)
    await expect(sheet).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await targets(page, 'case panel')
    await shot(page, 'phone-case-panel', { scroll: true })
    await sheet.getByRole('button', { name: 'Close' }).last().click()
  } finally {
    await page.setViewportSize({ width: 1440, height: 900 })
  }
})

test('the status tabs read in words, never as codes, while the list cannot be read', async () => {
  const { page } = hr()
  const list = /\/api\/v1\/hrms\/exits(\?|$)/
  const refuse = (route: Route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'FORCED', message: 'Forced for this test' } }) })
  expected = new Set([500])
  await page.route(list, refuse)
  try {
    await page.goto('/hrms/exits')
    // The server's labels are not known yet (the request failed): the page still says what each status means, in its own words.
    await expect(page.getByRole('button', { name: 'Try again' }).first()).toBeVisible({ timeout: 20_000 })
    for (const w of ['Recorded', 'Reviewed, awaiting approval', 'Approved, serving notice', 'Completed', 'Withdrawn']) await expect(page.getByRole('tab', { name: w, exact: true })).toBeVisible()
    await expect(page.getByText(/under_review/)).toHaveCount(0)
    await expect(page.getByRole('tab', { name: /^(recorded|approved|completed|withdrawn)$/ })).toHaveCount(0)
  } finally {
    await page.unroute(list, refuse)
    expected = new Set()
  }
  // The same words come back from the server once the list loads.
  await page.goto('/hrms/exits')
  await expect(page.getByRole('tab', { name: /^Reviewed, awaiting approval \(\d+\)$/ })).toBeVisible()
})

test('a resignation notice pops up for HR as its title alone: the person is named only in the bell', async () => {
  const { page } = hr()
  await page.goto('/hrms')
  await expect(page.getByRole('link', { name: 'Exit Management: open' })).toBeVisible()
  // The person is free to resign again (the earlier case was withdrawn); the Super Admin records it, so HR is told.
  const c = await mk(admin(), B, { reasonCategory: 'family', resignationDate: T.today })
  try {
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'A resignation was recorded' })
    await expect(toast.first()).toBeVisible({ timeout: 20_000 })
    // The pop-up sits below the top bar, so the bell stays in reach while it shows (a pop-up hovered by the mouse is kept on screen: one over the bell cannot be waited out).
    const bar = (await page.getByRole('banner').boundingBox())!
    await expect.poll(async () => (await toast.first().boundingBox())?.y ?? 0, { message: 'the pop-up starts below the top bar' }).toBeGreaterThanOrEqual(bar.y + bar.height)
    // Anyone looking at the screen sees the title only: no case number and no name in the pop-up.
    await expect(toast.first()).not.toContainText(c.no)
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: B.name })).toHaveCount(0)
    // The bell holds the whole text, for the HR person who opens it.
    await page.getByRole('button', { name: /^Notifications/ }).click()
    await expect(page.getByText(`${c.no}: ${B.name}`).first()).toBeVisible()
    await page.keyboard.press('Escape')
  } finally {
    ok(await call(admin(), 'POST', `/hrms/exits/${c.id}/withdraw`, { reason: 'Recorded for a test, so it is withdrawn.' }))
  }
})

// ---------------------------------------------------------------------------------------------------------------------
// The second review of the frontend: what it reads, what it says, who it lets in, and what two people at once see.

test('a notice about a resignation or a settlement reaches a lock screen as its title alone', async () => {
  // The service worker as the app serves it, run here with a stand-in for the browser: what it would show for each push.
  const res = await admin().api.request.get('/sw.js')
  expect(res.ok(), 'the service worker is served').toBeTruthy()
  const src = await res.text()
  const shown: { title: string; body: string; tag: string }[] = []
  const handlers: Record<string, (e: unknown) => void> = {}
  const self = {
    addEventListener: (type: string, fn: (e: unknown) => void) => { handlers[type] = fn },
    registration: { showNotification: async (title: string, o: { body: string; tag: string }) => { shown.push({ title, body: o.body, tag: o.tag }) } },
    location: { origin: 'http://localhost' },
    clients: {},
  }
  runInNewContext(src, { self, caches: {}, URL })
  const push = async (payload: Record<string, unknown>) => {
    let done: Promise<unknown> = Promise.resolve()
    handlers.push({ data: { json: () => payload, text: () => '' }, waitUntil: (p: Promise<unknown>) => { done = p } })
    await done
  }
  await push({ title: 'A resignation was recorded', body: 'EXT-2027-0001: Some Person', tag: 'hrms.exit.recorded', link: '/hrms/exits?exit=x' })
  await push({ title: 'A settlement needs approval', body: 'EXT-2027-0001: Some Person', tag: 'hrms.settlement.approve', link: '/hrms/exits/settlement' })
  await push({ title: 'A new to-do', body: 'Call the customer back', tag: 'task.assigned', link: '/todo' })
  expect(shown.map((s) => s.title)).toEqual(['A resignation was recorded', 'A settlement needs approval', 'A new to-do'])
  expect(shown[0].body, 'a resignation notice names nobody on a lock screen').toBe('')
  expect(shown[1].body, 'a settlement notice names nobody on a lock screen').toBe('')
  expect(shown[2].body, 'every other notice keeps its text').toBe('Call the customer back')
})

test('nothing confidential is read unasked: pages, focus and tabs read no case, handover or interview, and each opening is one reading', async () => {
  const { page } = hr()
  const reads: string[] = []
  const on = (r: { url(): string; method(): string }) => {
    const u = new URL(r.url())
    const m = /^\/api\/v1\/hrms\/exits\/[a-f0-9]{24}(?:\/(interview|handover))?$/.exec(u.pathname)
    if (r.method() === 'GET' && m) reads.push(`${m[1] ?? 'case'}${u.searchParams.get('include') ? `?include=${u.searchParams.get('include')}` : ''}`)
  }
  page.on('request', on)
  try {
    // The five pages list cases; none of them reads one.
    for (const [path, heading] of PAGES) {
      await page.goto(path)
      await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible()
    }
    await page.waitForTimeout(1000)
    expect(reads, 'a list page read something confidential').toEqual([])

    // A case is read when it is opened, once; focus and visibility changes read nothing; opening it again reads it again.
    await page.goto('/hrms/exits')
    await page.getByLabel('Search the resignations').fill(CASE.C.no)
    await row(page, CASE.C.no).click()
    const sheet = sheetOf(page, CASE.C.no)
    await expect(sheet.getByRole('button', { name: 'Read the case again (each reading is recorded)' })).toBeVisible()
    expect(reads).toEqual(['case'])
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('online')) })
    await page.waitForTimeout(1000)
    expect(reads, 'a focus or a reconnect read the case again').toEqual(['case'])
    await sheet.getByRole('button', { name: 'Close' }).last().click()
    await page.waitForTimeout(500)
    expect(reads, 'closing the panel read something').toEqual(['case'])
    await row(page, CASE.C.no).click()
    await expect(sheetOf(page, CASE.C.no).getByRole('button', { name: 'Read the case again (each reading is recorded)' })).toBeVisible()
    expect(reads, 'opening it again is a new reading').toEqual(['case', 'case'])

    // An interview: its words once on opening, its private notes only on a press of their own.
    reads.length = 0
    await page.goto(`/hrms/exits/interviews?case=${CASE.C.id}`)
    await expect(sheetOf(page, `Exit interview: ${CASE.C.no}`).getByText('Confidential', { exact: true })).toBeVisible()
    await page.waitForTimeout(800)
    expect(reads).toEqual(['interview'])
    await sheetOf(page, `Exit interview: ${CASE.C.no}`).getByRole('button', { name: 'Show the private notes (recorded again)' }).click()
    await expect(sheetOf(page, `Exit interview: ${CASE.C.no}`).getByRole('textbox', { name: 'Private notes' })).toBeVisible()
    expect(reads).toEqual(['interview', 'interview?include=notes'])

    // The clearance and the letters of a case read the case once; the handover only on its own press.
    reads.length = 0
    await page.goto(`/hrms/exits/clearance?case=${CASE.C.id}`)
    const clr = sheetOf(page, `Clearance: ${CASE.C.no}`)
    await expect(clr).toBeVisible()
    await expect(clr.getByRole('button', { name: 'Open the handover' }).first()).toBeVisible()
    await page.waitForTimeout(800)
    expect(reads).toEqual(['case'])
    await clr.getByRole('button', { name: 'Open the handover' }).first().click()
    await expect(clr.getByRole('group', { name: 'Hand over what this person holds' })).toBeVisible()
    expect(reads).toEqual(['case', 'handover'])
    reads.length = 0
    await page.goto(`/hrms/exits/letters?case=${CASE.C.id}`)
    await expect(sheetOf(page, `Letters: ${CASE.C.no}`)).toBeVisible()
    await page.waitForTimeout(800)
    expect(reads).toEqual(['case'])
  } finally {
    page.off('request', on)
  }
})

test('a case worked by two people at once: the one that is behind is refused in the server\'s words, shown the case as it stands, and nothing is added', async () => {
  const h = hr().page
  const R = await mk(admin(), B, { reasonCategory: 'family', resignationDate: T.today })
  try {
    await h.goto(`/hrms/exits?exit=${R.id}`)
    const sheet = sheetOf(h, R.no)
    await expect(sheet.getByRole('button', { name: 'Review', exact: true })).toBeEnabled()
    // The Super Admin reviews it on another screen first; the page here still offers the review.
    ok(await call(admin(), 'POST', `/hrms/exits/${R.id}/review`, {}))
    expected = new Set([409])
    try {
      await sheet.getByRole('button', { name: 'Review', exact: true }).click()
      const dlg = sheetOf(h, 'Review the resignation')
      await dlg.getByRole('button', { name: 'Mark it as reviewed' }).click()
      await expect(dlg).toBeHidden()
      await expect(sheet.getByText('The case changed', { exact: true })).toBeVisible()
      await expect(sheet.getByText('This resignation has been reviewed already.')).toBeVisible()
      await expect(h.locator('[data-sonner-toast]').filter({ hasText: `Reviewed ${R.no}` }), 'a refused review is never announced as done').toHaveCount(0)
      // The panel read the case again: it shows the review, and the review cannot be made twice.
      await expect(sheet.getByText('Reviewed', { exact: true }).first()).toBeVisible()
      const again = sheet.getByRole('button', { name: 'Review', exact: true })
      if (await again.count()) await expect(again).toBeDisabled()
      await shot(h, 'case-stale-review', { scroll: false })

      // Then the case is withdrawn on the other screen; a note typed here is refused, and is not kept.
      ok(await call(admin(), 'POST', `/hrms/exits/${R.id}/withdraw`, { reason: 'Taken back while the other page was open.' }))
      const note = `Late note ${stamp()}`
      await sheet.getByLabel('Add a note').fill(note)
      await sheet.getByRole('button', { name: 'Add the note' }).click()
      await expect(sheet.getByText(/is withdrawn: no more notes can be added\./)).toBeVisible()
      await expect(h.locator('[data-sonner-toast]').filter({ hasText: 'The note was added.' }), 'a refused note is never announced as added').toHaveCount(0)
      await expect(sheet.getByRole('button', { name: 'Add the note' })).toHaveCount(0)
      expect(JSON.stringify(ok(await call(admin(), 'GET', `/hrms/exits/${R.id}`)))).not.toContain(note)
    } finally {
      expected = new Set()
    }
    await sheet.getByRole('button', { name: 'Close' }).last().click()
  } finally {
    // Already withdrawn above; if the test stopped earlier the case is closed here so the person is free again.
    await call(admin(), 'POST', `/hrms/exits/${R.id}/withdraw`, { reason: 'Recorded for a test, so it is withdrawn.' })
  }
})

test('an exit interview open on two screens: the one that is behind is refused, shows what the other saved, and keeps what it typed', async () => {
  const h = hr().page
  const a = admin().page
  const api = `/hrms/exits/${CASE.C.id}/interview`
  // Words saved before any day is fixed: the interview is "started", not "scheduled", and every screen says so.
  ok(await call(admin(), 'PUT', api, { experience: 'Words from the first person' }))
  await a.goto(`/hrms/exits?exit=${CASE.C.id}`)
  await expect(sheetOf(a, CASE.C.no).getByText('Started, no day fixed', { exact: true })).toBeVisible()
  await a.goto('/hrms/exits/interviews')
  await a.getByLabel('Search the interviews').fill(CASE.C.no)
  await expect(row(a, CASE.C.no).getByText('Started, no day fixed', { exact: true })).toBeVisible()
  await expect(row(a, CASE.C.no)).not.toContainText('Scheduled')

  const path = `/hrms/exits/interviews?case=${CASE.C.id}`
  await h.goto(path)
  const hs = sheetOf(h, `Exit interview: ${CASE.C.no}`)
  await expect(hs.getByLabel('Their experience of working here')).toHaveValue('Words from the first person')
  await expect(hs.getByText('Started, no day fixed', { exact: true })).toBeVisible()
  // A second person saves two boxes on another screen.
  await a.goto(path)
  const as = sheetOf(a, `Exit interview: ${CASE.C.no}`)
  await expect(as.getByLabel('Their experience of working here')).toHaveValue('Words from the first person')
  await as.getByLabel('Their experience of working here').fill('Admin words on experience')
  await as.getByLabel('Suggestions', { exact: true }).fill('Admin words on suggestions')
  await as.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(a.locator('[data-sonner-toast]').filter({ hasText: 'The interview was saved.' })).toBeVisible()

  // The page that is behind changes one of the same boxes and saves: refused, in the server's words, and not announced as saved.
  await hs.getByLabel('Their experience of working here').fill('HR words on experience')
  expected = new Set([409])
  try {
    await hs.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(hs.getByText('The interview changed', { exact: true })).toBeVisible()
    await expect(hs.getByText(/was changed by someone else a moment ago/)).toBeVisible()
    await expect(h.locator('[data-sonner-toast]').filter({ hasText: 'The interview was saved.' }), 'a refused save is never announced as saved').toHaveCount(0)
  } finally {
    expected = new Set()
  }
  // It read the interview again: the box that was not touched shows the other person's words (they are not put back), and the box that was
  // typed in keeps its words and says whose words they would replace.
  await expect(hs.getByLabel('Suggestions', { exact: true })).toHaveValue('Admin words on suggestions')
  await expect(hs.getByLabel('Their experience of working here')).toHaveValue('HR words on experience')
  await expect(hs.getByText('Someone else saved this while you were typing: "Admin words on experience". Saving replaces their words.')).toBeVisible()
  await shot(h, 'interview-stale-save', { scroll: true })
  expect(ok(await call(admin(), 'GET', api)).interview.experience, 'the older page wrote nothing').toBe('Admin words on experience')
  // Saved again on purpose: it goes through, and the other person's suggestion is still there.
  await hs.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(h.locator('[data-sonner-toast]').filter({ hasText: 'The interview was saved.' })).toBeVisible()
  await expect(hs.getByText(/Someone else saved this while you were typing/)).toHaveCount(0)
  const now = ok(await call(admin(), 'GET', api)).interview
  expect(now.experience).toBe('HR words on experience')
  expect(now.suggestions).toBe('Admin words on suggestions')
  await hs.getByRole('button', { name: 'Close' }).last().click()
  await as.getByRole('button', { name: 'Close' }).last().click()
})

test('an HR person who is leaving finds their own case in no panel, no request and no notice', async () => {
  test.skip(!who.hr2 || !CASE.HR2, 'No second HR login was made for this run')
  const w = who.hr2
  expected = new Set([404])
  try {
    for (const path of [`/hrms/exits/notice?exit=${CASE.HR2.id}`, `/hrms/exits/clearance?case=${CASE.HR2.id}`, `/hrms/exits/interviews?case=${CASE.HR2.id}`, `/hrms/exits/letters?case=${CASE.HR2.id}`]) {
      await w.page.goto(path)
      await expect(w.page.getByText('Case not found'), path).toBeVisible()
      await expect(w.page.getByText(CASE.HR2.no), path).toHaveCount(0)
    }
    const base = `/hrms/exits/${CASE.HR2.id}`
    const tries: [('GET' | 'POST' | 'PUT'), string, unknown?][] = [
      ['GET', `${base}/interview`], ['GET', `${base}/interview?include=notes`], ['PUT', `${base}/interview`, { experience: 'Words about myself' }],
      ['GET', `${base}/handover`], ['POST', `${base}/handover/reassign`, { kind: 'leads', toUserId: RECEIVER.id, all: true }],
      ['PUT', `${base}/clearance/laptop_returned`, { status: 'cleared' }], ['POST', `${base}/letters`, { type: 'relieving_letter' }],
      ['POST', `${base}/complete`, {}], ['POST', `${base}/review`, {}], ['POST', `${base}/withdraw`, { reason: 'Taking it back myself' }],
    ]
    for (const [method, p, body] of tries) expect((await call(w, method, p, body)).status, `${method} ${p}`).toBe(404)
  } finally {
    expected = new Set()
  }
  // Their bell holds no notice about it (the others were told, and the person leaving was not).
  const bell = ok(await call(w, 'GET', '/notifications')).items as unknown[]
  const all = JSON.stringify(bell)
  expect(all).not.toContain(CASE.HR2.no)
  expect(all).not.toContain(CASE.HR2.id)
  // Nothing was written by the refused attempts above: the case has no interview.
  expect(ok(await call(admin(), 'GET', `/hrms/exits/${CASE.HR2.id}/interview`)).interview).toBeNull()
})

test('a completed case does not call an open account closed; releasing a letter is said to tell the employee, and it does', async ({ browser }) => {
  test.skip(!A.made, 'The leaver is a sample employee: their sign-in is not switched on and off by a test')
  const { page } = hr()
  await page.goto(`/hrms/exits/letters?case=${CASE.A.id}`)
  const letters = sheetOf(page, `Letters: ${CASE.A.no}`)
  await expect(letters.getByText(/releasing a letter puts a "document is ready with HR" notice in the employee's own notifications in the app/)).toBeVisible()
  await letters.getByRole('button', { name: 'Close' }).last().click()
  // The sign-in is switched on again (as the Team page could), behind the page.
  ok(await call(admin(), 'PATCH', `/users/${A.id}`, { status: 'active' }))
  try {
    const fresh = await browser.newContext()
    try {
      const login = await fresh.request.post('/api/v1/auth/login', { data: { email: A.email, password: PASSWORD } })
      expect(login.ok(), 'the leaver can sign in once the account is not disabled').toBeTruthy()
      const token = (await login.json()).data.accessToken as string
      const bell = await fresh.request.get('/api/v1/notifications', { headers: { authorization: `Bearer ${token}` } })
      const ready = ((await bell.json()).data.items as { type: string; title: string }[]).filter((n) => n.type === 'hrms.document.ready')
      expect(ready.length, 'the release of each letter told the leaver in the app').toBeGreaterThanOrEqual(2)
      expect(ready[0].title).toBe('A document is ready with HR')
    } finally {
      await fresh.close()
    }
    await page.goto(`/hrms/exits?exit=${CASE.A.id}`)
    const panel = sheetOf(page, CASE.A.no)
    await expect(panel.getByText('The exit is completed')).toBeVisible()
    await expect(panel.getByText('Sign-in was switched off when it was completed, but the account is not disabled now.')).toBeVisible()
    await expect(panel.getByText(/Sign-in is disabled: the person is signed out everywhere/)).toHaveCount(0)
    await expect(panel.getByText('The account was already closed.')).toHaveCount(0)
    await shot(page, 'case-completed-account-open', { scroll: true })
    await panel.getByRole('button', { name: 'Close' }).last().click()
  } finally {
    ok(await call(admin(), 'PATCH', `/users/${A.id}`, { status: 'disabled' }))
  }
  await page.goto(`/hrms/exits?exit=${CASE.A.id}`)
  await expect(sheetOf(page, CASE.A.no).getByText(/Sign-in is disabled: the person is signed out everywhere/)).toBeVisible()
  await sheetOf(page, CASE.A.no).getByRole('button', { name: 'Close' }).last().click()
})

test("a clearance item open on two screens: the one that is behind is refused in the server's words, shown the case as it stands, and the other person's notes stay", async () => {
  const h = hr().page
  const R = await mk(admin(), B, { reasonCategory: 'family', resignationDate: T.today })
  try {
    await h.goto(`/hrms/exits/clearance?case=${R.id}`)
    const sheet = sheetOf(h, `Clearance: ${R.no}`)
    await expect(sheet).toBeVisible()
    const label = 'Software and account access revoked'
    const card = sheet.getByRole('listitem').filter({ has: h.getByText(label, { exact: true }) })
    // This screen opens the item and types; another screen saves the same item first.
    await sheet.getByRole('button', { name: `Update ${label}` }).click()
    const dlg = sheetOf(h, label)
    await dlg.getByLabel('Notes').fill('HR notes typed on the older page')
    ok(await call(admin(), 'PUT', `/hrms/exits/${R.id}/clearance/access_revoked`, { notes: 'Notes from the other screen' }))
    expected = new Set([409])
    try {
      await dlg.getByRole('button', { name: 'Save' }).click()
      await expect(dlg).toBeHidden()
      await expect(sheet.getByText('The case changed', { exact: true })).toBeVisible()
      await expect(sheet.getByText('Someone changed this item; read it again.')).toBeVisible()
      await expect(h.locator('[data-sonner-toast]').filter({ hasText: `${label}: saved.` }), 'a refused save is never announced as saved').toHaveCount(0)
      await shot(h, 'clearance-stale-item', { scroll: true })
    } finally {
      expected = new Set()
    }
    // The case was read again: the item shows the other person's notes and the older page wrote nothing.
    await expect(card).toContainText('Notes from the other screen')
    await expect(card).not.toContainText('HR notes typed on the older page')
    const items = ok(await call(admin(), 'GET', `/hrms/exits/${R.id}`)).clearance.items as { key: string; notes?: string }[]
    expect(items.find((i) => i.key === 'access_revoked')?.notes).toBe('Notes from the other screen')
    // Saved again from the fresh read: it goes through.
    await sheet.getByRole('button', { name: `Update ${label}` }).click()
    const again = sheetOf(h, label)
    await expect(again.getByLabel('Notes')).toHaveValue('Notes from the other screen')
    await again.getByLabel('Notes').fill('HR notes, after reading the other ones')
    await again.getByRole('button', { name: 'Save' }).click()
    await expect(again).toBeHidden()
    await expect(card).toContainText('HR notes, after reading the other ones')
    await expect(sheet.getByText('The case changed', { exact: true })).toHaveCount(0)
  } finally {
    await call(admin(), 'POST', `/hrms/exits/${R.id}/withdraw`, { reason: 'Recorded for a test, so it is withdrawn.' })
  }
})

test('the exit interview of a case that is not on the list the page holds still names the person, and the page reads nothing more to do it', async () => {
  const h = hr().page
  const caseReads: string[] = []
  const on = (r: { method(): string; url(): string }) => { if (r.method() === 'GET' && new RegExp(`/hrms/exits/${CASE.C.id}(\\?|$)`).test(r.url())) caseReads.push(r.url()) }
  h.on('request', on)
  try {
    // The list is on its "Completed" tab, where this case is not: the panel opened by the link has no row to take the person from.
    await h.goto(`/hrms/exits/interviews?status=completed&case=${CASE.C.id}`)
    const sheet = sheetOf(h, `Exit interview: ${CASE.C.no}`)
    await expect(sheet).toBeVisible()
    await expect(sheet.getByText('Confidential', { exact: true })).toBeVisible()
    await expect(sheet).toContainText(C.name)
    await expect(row(h, CASE.C.no)).toHaveCount(0)
    expect(caseReads, 'the case itself is not read to find its person').toHaveLength(0)
    await shot(h, 'interview-case-not-on-the-list')
    // Scheduling from this panel knows the last working day of the case, though the panel had no row to take it from.
    await sheet.getByRole('button', { name: 'Schedule the interview' }).click()
    const when = sheetOf(h, 'Schedule the exit interview')
    await expect(when).toBeVisible()
    await expect(when).toContainText(`${CASE.C.no}: India time`)
    await expect(when.getByText(/^On or before the last working day, .*, and not in the past\.$/)).toBeVisible()
    await when.getByRole('button', { name: 'Cancel' }).click()
    await sheet.getByRole('button', { name: 'Close' }).last().click()
  } finally {
    h.off('request', on)
  }
})
