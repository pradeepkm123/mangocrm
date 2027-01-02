import type { APIRequestContext, Browser, BrowserContext, Locator, Page } from '@playwright/test'
import { test, expect, signIn, PASSWORD } from './fixtures'
import { keepPagesMoving } from './keep-moving'

/**
 * Human Resources, closing round (exit and settlement), independent review: what the first build's own tests do not look at.
 *
 *  1. A settlement that was closed with nothing paid to the employee (the employee owes the company) is called "Closed, nothing paid" everywhere it is
 *     shown, not only in the list: the top of its own panel, and the exit case (the step of the tracker and the line of the case), while a settlement that
 *     was paid still says "Paid" in all of them.
 *  2. A clearance item (one far down the panel) open on two screens, worked with the keyboard alone: the refused save is announced (an alert) and the alert is
 *     brought into view, the other person's words are on the page and nothing of the older page was written; and after the refusal, after a save and after
 *     Escape focus is on the button that opened the dialog, not lost to the page body.
 *  3. A payment whose answer is lost AND whose check (the one re-reading of the settlement) also fails: the dialog says it cannot tell, stays open, and the
 *     second press is refused by the server because the payment is already recorded: the page then shows that payment, and nothing was recorded twice.
 *  4. The last step of an exit ("Complete the exit") calls a settlement that was closed with nothing paid "closed", not "paid"; closing its dialog gives focus
 *     back to the button that opened it.
 *  5. An exit interview refused as changed shows its refusal on screen, though the Save button is far below the top of the panel.
 *  6. The steps and the history of an exit case, and the list of what is left in the last step (the server's words), write a day as "29 Jan 2027", not "2027-01-29".
 *  7. A reading of a settlement that was asked for before a step and answered after it (a slow network, a busy server) does not lay the older settlement over the
 *     step's own answer: the approval that was recorded is still on the panel.
 *  8. The same for the panel of an exit case: a reading asked for by Read again before the review was recorded does not bring the case back to "Recorded".
 *
 * The people who leave are made through the API for the run (a throwaway login each; a sample employee when the plan has no free seat). Set SHOTS to a
 * folder to take screenshots (desktop light and phone dark) at the key moments. CLOSEC_NO_SCROLL=1 turns scrollIntoView off in the pages, which is how the
 * screens were before a refusal was brought into view: checks 2 and 5 then fail, which is how they are shown to check something.
 */

const stamp = () => String(Date.now() % 100000)
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`)
  x.setUTCDate(x.getUTCDate() + n)
  return x.toISOString().slice(0, 10)
}

type Who = { ctx: BrowserContext; api: BrowserContext; page: Page; problems: string[]; email: string }
type Res = { status: number; data: any; error?: { code?: string; message?: string } } // eslint-disable-line @typescript-eslint/no-explicit-any
type Person = { id: string; name: string; email: string }
type Fixture = { person: Person; caseId: string; caseNo: string; setId?: string; setNo?: string }
const who: Record<string, Who> = {}
const tokens: Record<string, string> = {}
const T: Record<string, string> = {}
/** Requests a test provokes on purpose, by status. */
let expected = new Set<number>()
const SAMPLES = ['Senthil Kumar', 'Bala Murugan', 'Vignesh Ravi', 'Ganesh Pandian']
let sampleAt = 0

async function person(browser: Browser, email: string): Promise<Who> {
  const ctx = await browser.newContext()
  await keepPagesMoving(ctx)
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  // CLOSEC_NO_SCROLL=1 turns scrollIntoView off in the page: the screens as they were before a refusal was scrolled into view, to see those checks fail.
  await ctx.addInitScript((off) => { if (off) Element.prototype.scrollIntoView = () => undefined }, process.env.CLOSEC_NO_SCROLL === '1')
  const page = await ctx.newPage()
  const problems: string[] = []
  page.on('console', (m) => { if (m.type() === 'error' && !(expected.size && /status of (\d+)/.test(m.text()) && expected.has(Number(/status of (\d+)/.exec(m.text())?.[1]))) && !/Failed to load resource: net::ERR_FAILED/.test(m.text())) problems.push(`console: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 400 && !expected.has(r.status())) problems.push(`http ${r.status()} ${r.request().method()} ${r.url()}`) })
  await signIn(page, email)
  return { ctx, api: await browser.newContext(), page, problems, email }
}
async function bearer(w: Who, fresh = false) {
  if (!fresh && tokens[w.email]) return tokens[w.email]
  const res = await (w.api.request as APIRequestContext).post('/api/v1/auth/login', { data: { email: w.email, password: PASSWORD } })
  expect(res.ok(), `API sign-in of ${w.email}`).toBeTruthy()
  tokens[w.email] = (await res.json()).data.accessToken
  return tokens[w.email]
}
async function call(w: Who, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<Res> {
  const send = async (fresh: boolean) => w.api.request.fetch(`/api/v1${path}`, { method, headers: { authorization: `Bearer ${await bearer(w, fresh)}` }, ...(body !== undefined ? { data: body } : {}) })
  let r = await send(false)
  if (r.status() === 401) r = await send(true)
  const json = await r.json().catch(() => ({}))
  return { status: r.status(), data: json.data, error: json.error }
}
const ok = (r: Res, status = 200) => {
  expect(r.status, `${r.status}: ${JSON.stringify(r.error ?? '')}`).toBe(status)
  return r.data
}
const admin = () => who.admin
const hr = () => who.hr
const sheetOf = (page: Page, title: string | RegExp) => page.getByRole('dialog', { name: title })
const toast = (page: Page, text: string | RegExp) => page.locator('[data-sonner-toast]').filter({ hasText: text })

/** Brings what is shown (the first of the matches that can be seen) into view before a screenshot; a screenshot is never worth a failed test. */
const bring = (at: Locator) => at.filter({ visible: true }).first().scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => undefined)

/** Desktop light, then phone dark, into SHOTS (when it is set); the phone never scrolls sideways. `at` is brought into view first. */
async function shot(page: Page, name: string, at?: Locator) {
  const dir = process.env.SHOTS
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `${name}: the page scrolls sideways at 390 px`).toBeLessThanOrEqual(390)
  if (at) await bring(at)
  if (dir) await page.screenshot({ path: `${dir}/${name}-phone-dark.png` })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(400)
  if (at) await bring(at)
  if (dir) await page.screenshot({ path: `${dir}/${name}-desktop-light.png` })
}

/** What has focus, described, read every 25 ms for `ms` milliseconds: the changes ("120 ms: button "Update Laptop"") and the last state. Start it before the key press it is to watch. */
const focusFor = (page: Page, ms: number) => page.evaluate((span) => new Promise<{ moves: string[]; last: string }>((resolve) => {
  const desc = (e: Element | null) => (!e || e === document.body ? 'the page body' : `${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 50)}" in ${e.closest('[role=dialog]') ? 'the panel' : 'the page'}${e.isConnected ? '' : ' (removed)'}`)
  const moves: string[] = []
  const t0 = performance.now()
  let last = ''
  const tick = () => {
    const now = desc(document.activeElement)
    if (now !== last) { moves.push(`${Math.round(performance.now() - t0)} ms: ${now}`); last = now }
    if (performance.now() - t0 < span) setTimeout(tick, 25)
    else resolve({ moves, last })
  }
  tick()
}), ms)

/** A leaver with a salary and a resignation that the Super Admin has reviewed and approved (last working day today, or `daysToGo` days from today); with `upTo` set to 'recorded' the resignation is only recorded. */
async function leaver(label: string, daysToGo = 0, upTo: 'recorded' | 'approved' = 'approved'): Promise<Fixture> {
  const roles = ok(await call(admin(), 'GET', '/roles')).roles as { id: string; key: string }[]
  const role = roles.find((r) => r.key === 'sales_executive')
  const n = `${stamp()}${Math.floor(10 + Math.random() * 89)}`
  const made = role ? await call(admin(), 'POST', '/users', { name: `${label} ${n}`, email: `closec.e2e.${n}@example.com`, roleId: role.id, title: 'Sales Executive', password: PASSWORD }) : null
  let p: Person
  if (made && made.status === 201) p = { id: made.data.user.id, name: `${label} ${n}`, email: `closec.e2e.${n}@example.com` }
  else {
    const name = SAMPLES[sampleAt++]
    test.skip(!name, 'The plan has no free seat and the sample employees are used up')
    const found = (ok(await call(admin(), 'GET', `/hrms/employees?q=${encodeURIComponent(name)}&status=active&limit=10`)).items as { id: string; name: string }[]).find((x) => x.name === name)
    expect(found, `the sample employee ${name}`).toBeTruthy()
    p = { id: found!.id, name, email: '' }
  }
  ok(await call(admin(), 'PUT', `/payroll/employees/${p.id}`, {
    joinDate: addDays(T.today, -400),
    salary: { mode: 'monthly', monthly: 24000, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' },
    rules: { freeLeaveDays: 1, freePermissions: 2, overtimePerHour: 0 },
  }))
  const c = ok(await call(admin(), 'POST', '/hrms/exits', { userId: p.id, resignationDate: addDays(T.today, -2), proposedLastDay: addDays(T.today, daysToGo), reasonCategory: 'better_opportunity' }), 201)
  if (upTo === 'recorded') return { person: p, caseId: c.id, caseNo: c.caseNo }
  ok(await call(admin(), 'POST', `/hrms/exits/${c.id}/review`, {}))
  ok(await call(admin(), 'POST', `/hrms/exits/${c.id}/approve`, { confirmedLastDay: addDays(T.today, daysToGo) }))
  return { person: p, caseId: c.id, caseNo: c.caseNo }
}

/** A settlement for the case, confirmed three times and approved twice (HR prepares, the Super Admin approves), and paid when `pay` is set. */
async function settlement(f: Fixture, { deduct = 0, pay = false, verifiedOnly = false }: { deduct?: number; pay?: boolean; verifiedOnly?: boolean } = {}) {
  let s = ok(await call(hr(), 'POST', `/hrms/exits/${f.caseId}/settlement`, {}), 201)
  const ops: unknown[] = s.lines.filter((l: { needsConfirmation?: boolean; override?: unknown }) => l.needsConfirmation && !l.override).map((l: { key: string }) => ({ op: 'override', key: l.key, amount: 0, reason: 'Paid another way, checked with Finance' }))
  if (deduct) ops.push({ op: 'add', side: 'deduction', topic: 'other', label: 'Advance paid outside payroll', amount: deduct, reason: 'Approved by the finance head, recovered in full' })
  if (ops.length) s = ok(await call(hr(), 'PUT', `/hrms/settlements/${s.id}/lines`, { version: s.version, ops }))
  for (const step of ['attendanceSalary', 'incentivesClaims', 'benefitsDeductions']) s = ok(await call(hr(), 'POST', `/hrms/settlements/${s.id}/verify`, { step, version: s.version }))
  if (verifiedOnly) {
    f.setId = s.id
    f.setNo = s.settlementNo
    return s
  }
  ok(await call(admin(), 'POST', `/hrms/settlements/${s.id}/hr-approve`, { version: s.version }))
  s = ok(await call(admin(), 'GET', `/hrms/settlements/${s.id}`))
  s = ok(await call(admin(), 'POST', `/hrms/settlements/${s.id}/approve`, { version: s.version }))
  if (pay) s = ok(await call(admin(), 'POST', `/hrms/settlements/${s.id}/payment`, { reference: `CLOSEC-${stamp()}-${Math.floor(Math.random() * 900 + 100)}`, date: T.today, mode: 'bank', version: s.version }))
  f.setId = s.id
  f.setNo = s.settlementNo
  return s
}

// The tests share the people and pages made in beforeAll, so one that fails skips the rest. With CLOSEC_CONTINUE=1 the run goes on after a failure (each test then starts
// from a fresh sign-in): that is how the checks are shown to fail on the old screens and pass on the new ones.
test.describe.configure({ mode: process.env.CLOSEC_CONTINUE === '1' ? 'default' : 'serial', timeout: 240_000 })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000)
  who.hr = await person(browser, 'hr@demo.local')
  who.admin = await person(browser, 'admin@demo.local')
  T.today = ok(await call(admin(), 'GET', '/hrms/settlements?limit=1')).today
  expect(T.today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
})
test.afterAll(async () => {
  const bad = Object.entries(who).flatMap(([name, w]) => w.problems.map((p) => `${name}: ${p}`))
  await Promise.all(Object.values(who).flatMap((w) => [w.ctx.close(), w.api.close()]))
  expect(bad, bad.join('\n')).toEqual([])
})

// =====================================================================================================

test('a settlement closed with nothing paid says so in the list, in its own panel and on the exit case; a paid one says Paid in all three', async () => {
  const owes = await leaver('Closed Owes')
  const paid = await leaver('Closed Paid')
  const so = await settlement(owes, { deduct: 90000, pay: true })
  const sp = await settlement(paid, { pay: true })
  expect(so.payment.direction).toBe('from_employee')
  expect(sp.payment.direction).toBe('to_employee')
  const page = admin().page

  // The panel of each: the badge at its top and the line under its title.
  for (const [f, words, other] of [[owes, 'Closed, nothing paid', 'Paid'], [paid, 'Paid', 'Closed, nothing paid']] as const) {
    await page.goto(`/hrms/settlements?settlement=${f.setId}`)
    const sheet = sheetOf(page, f.setNo!)
    await expect(sheet).toBeVisible({ timeout: 45_000 })
    await expect(sheet.getByRole('heading', { name: 'Totals' })).toBeVisible({ timeout: 30_000 })
    // The row at the top of the panel: the badge of the status, and "Version N of the figures" beside it.
    const top = sheet.locator('small', { hasText: /^Version \d+ of the figures$/ }).locator('xpath=..')
    await expect(top.getByText(words, { exact: true }), `the badge of ${f.setNo}`).toBeVisible()
    await expect(top.getByText(other, { exact: true })).toHaveCount(0)
    await expect(sheet).toHaveAccessibleDescription(new RegExp(` · ${words}$`))
    // The history names the step that ended it in the same words: a settlement closed with nothing paid has no "Payment recorded" in its history.
    const history = sheet.getByRole('list', { name: 'History of the settlement' })
    const closing = history.getByRole('listitem').filter({ hasText: words === 'Paid' ? 'Recorded the payment (bank)' : 'Closed with nothing paid to the employee (recorded as bank)' })
    await expect(closing, `the history of ${f.setNo}`).toHaveCount(1)
    await expect(closing.getByText(words === 'Paid' ? 'Payment recorded' : 'Closed, nothing paid', { exact: true })).toBeVisible()
    await expect(history.getByText(words === 'Paid' ? 'Closed, nothing paid' : 'Payment recorded', { exact: true })).toHaveCount(0)
    // Under the link to the resignation: once the payment is recorded, or the record closed with nothing paid, the letters and the closing of the exit no longer wait for it.
    const waits = sheet.getByText(/^Resignation .* · last working day /)
    await expect(waits, `what the letters wait for, in the panel of ${f.setNo}`).toContainText(words === 'Paid' ? 'Its payment is recorded, so a relieving letter and the closing of the exit no longer wait for it.' : 'It is closed with nothing paid, so a relieving letter and the closing of the exit no longer wait for it.')
    await expect(waits).not.toContainText('wait for this settlement to be paid')
    await shot(page, `panel-${words === 'Paid' ? 'paid' : 'closed'}`)
    await sheet.getByRole('button', { name: 'Close' }).last().click()
    await expect(sheet).toBeHidden()
  }

  // The list.
  await page.goto('/hrms/settlements')
  for (const [f, words] of [[owes, 'Closed, nothing paid'], [paid, 'Paid']] as const) {
    await page.getByLabel('Search the settlements').fill(f.setNo!)
    const listed = page.getByRole('row').filter({ hasText: f.setNo! })
    await expect(listed.getByText(words, { exact: true })).toBeVisible()
    // On the phone the rows are cards: the settlement number is what is on both.
    await shot(page, `list-${words === 'Paid' ? 'paid' : 'closed'}`, page.getByText(f.setNo!, { exact: true }))
  }

  // The exit case: the tracker step and the line "Final settlement".
  for (const [f, words] of [[owes, 'Closed, nothing paid'], [paid, 'Paid']] as const) {
    await page.goto(`/hrms/exits?exit=${f.caseId}`)
    const sheet = sheetOf(page, f.caseNo)
    await expect(sheet).toBeVisible({ timeout: 45_000 })
    const step = sheet.getByRole('list', { name: 'The twelve steps of the exit' }).getByRole('listitem').filter({ hasText: 'Full and final settlement' })
    await expect(step.getByText(words, { exact: true }), `the tracker step of ${f.caseNo}`).toBeVisible()
    const line = sheet.getByRole('listitem').filter({ has: page.getByText('Final settlement', { exact: true }) })
    await expect(line.getByText(words, { exact: true })).toBeVisible()
    if (words !== 'Paid') await expect(step).not.toContainText(/\bPaid\b/)
    await shot(page, `exit-case-${words === 'Paid' ? 'paid' : 'closed'}`)
    await sheet.getByRole('button', { name: 'Close' }).last().click()
  }
})

test('a clearance item open on two screens, worked with the keyboard alone: the refusal is announced and seen, focus stays on the page, and the other person\'s words are there', async () => {
  const f = await leaver('Item Keys')
  const page = admin().page
  await page.goto(`/hrms/exits/clearance?case=${f.caseId}`)
  const sheet = sheetOf(page, `Clearance: ${f.caseNo}`)
  await expect(sheet).toBeVisible({ timeout: 45_000 })
  // An item far down the panel (the seventh card of ten): the refusal is put at the top, so it is out of sight once the person is working on this item.
  const label = 'Software and account access revoked'
  const update = sheet.getByRole('button', { name: `Update ${label}` })
  await update.focus()
  await expect(sheet.getByText(/of 10 completed/), 'the top of the panel is out of sight while the item is worked on').not.toBeInViewport()
  await page.keyboard.press('Enter')
  const dlg = sheetOf(page, label)
  await expect(dlg).toBeVisible()
  // Another screen saves the same item while this one is open.
  ok(await call(hr(), 'PUT', `/hrms/exits/${f.caseId}/clearance/access_revoked`, { notes: 'Confirmed by the approver on the other screen' }))
  await dlg.getByLabel('Notes').focus()
  await page.keyboard.type('Typed with the keyboard on the older page')
  await expect(dlg.getByLabel('Notes')).toHaveValue('Typed with the keyboard on the older page')
  await dlg.getByRole('button', { name: 'Save' }).focus()
  expected = new Set([409])
  try {
    const watched = focusFor(page, 3500)
    await page.keyboard.press('Enter')
    await expect(dlg).toBeHidden()
    const alert = sheet.getByRole('alert').filter({ hasText: 'The case changed' })
    await expect(alert).toContainText('Someone changed this item; read it again.')
    await expect(alert).toContainText('It was read again just now.')
    // The refusal is brought into view: not left above the top edge of what is on screen.
    await expect(alert, 'the refusal is on screen').toBeInViewport()
    await expect(toast(page, `${label}: saved.`), 'a refused save is never announced as saved').toHaveCount(0)
    await shot(page, 'clearance-stale-keyboard', alert)
    // Focus is on something of the panel (the button that opened the dialog), not left on the page body.
    const { moves, last } = await watched
    console.log(`Focus after the refused save:\n  ${moves.join('\n  ')}`)
    expect(last, 'focus is not lost to the page body').not.toBe('the page body')
  } finally {
    expected = new Set()
  }
  // The other person's words are on the item, and the older page wrote nothing.
  const card = sheet.getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) })
  await expect(card).toContainText('Confirmed by the approver on the other screen')
  await expect(card).not.toContainText('Typed with the keyboard')
  // Again from the fresh read, by keyboard: it goes through, and focus is back on the button that opened the dialog.
  await sheet.getByRole('button', { name: `Update ${label}` }).focus()
  await page.keyboard.press('Enter')
  const again = sheetOf(page, label)
  await expect(again.getByLabel('Notes')).toHaveValue('Confirmed by the approver on the other screen')
  await again.getByLabel('Notes').focus()
  await page.keyboard.press('End')
  await page.keyboard.type(' and read by me')
  await again.getByRole('button', { name: 'Save' }).focus()
  const saved = focusFor(page, 3500)
  await page.keyboard.press('Enter')
  await expect(again).toBeHidden()
  await expect(card).toContainText('Confirmed by the approver on the other screen and read by me')
  await expect(sheet.getByText('The case changed', { exact: true })).toHaveCount(0)
  const after = await saved
  console.log(`Focus after the save:\n  ${after.moves.join('\n  ')}`)
  expect(after.last, 'after a save, focus is not lost to the page body').not.toBe('the page body')
  // Escape on the dialog gives focus back too.
  await sheet.getByRole('button', { name: `Update ${label}` }).focus()
  await page.keyboard.press('Enter')
  const third = sheetOf(page, label)
  await expect(third).toBeVisible()
  // Escape belongs to a dialog only once Radix has made it the top layer, which it does a few renders after the dialog is drawn (measured on this page: a
  // key pressed within about 30 ms of it being drawn, and focus already inside, is lost; from 30 ms on it closes it). A person cannot be that quick, and a
  // test that is must wait the honest moment: focus is inside and the opening animation is over.
  await expect(third.locator(':focus')).toHaveCount(1)
  await third.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined))))
  const escaped = focusFor(page, 3500)
  await page.keyboard.press('Escape')
  await expect(third).toBeHidden()
  const back = await escaped
  console.log(`Focus after Escape:\n  ${back.moves.join('\n  ')}`)
  expect(back.last, 'after Escape, focus is not lost to the page body').not.toBe('the page body')
})

test('a payment whose answer is lost and whose check also fails: the dialog says it cannot tell, and the second press is refused because the payment is recorded', async () => {
  const f = await leaver('Lost Twice')
  const s = await settlement(f, { deduct: 0 })
  expect(s.status).toBe('approved')
  const page = admin().page
  const posts: string[] = []
  const reads: string[] = []
  const onReq = (r: { method(): string; url(): string }) => {
    if (r.method() === 'POST' && /\/payment$/.test(r.url())) posts.push(r.url())
    if (r.method() === 'GET' && new RegExp(`/hrms/settlements/${f.setId}(\\?|$)`).test(r.url())) reads.push(r.url())
  }
  page.on('request', onReq)
  const gate = (url: URL) => url.pathname === `/api/v1/hrms/settlements/${f.setId}/payment`
  const one = (url: URL) => url.pathname === `/api/v1/hrms/settlements/${f.setId}`
  try {
    await page.goto(`/hrms/settlements?settlement=${f.setId}`)
    const sheet = sheetOf(page, f.setNo!)
    await expect(sheet.getByRole('heading', { name: 'Totals' })).toBeVisible({ timeout: 45_000 })
    await sheet.getByRole('button', { name: 'Record the payment…' }).click()
    const pay = sheetOf(page, 'Record the payment')
    const reference = `LOST2-${stamp()}`
    await pay.getByLabel('Payment reference').fill(reference)
    await pay.getByLabel('Payment day').fill(T.today)
    await pay.getByLabel(/^How was it (paid|recorded)\?$/).selectOption({ label: 'Bank transfer' })
    // The server takes the payment and the answer is lost; and the reading that would show it fails too.
    expected = new Set([504])
    await page.route(gate, async (route) => { await route.fetch(); await route.fulfill({ status: 504, contentType: 'text/plain', body: 'Gateway Timeout' }) })
    await page.route(one, (route) => route.abort('failed'))
    const before = reads.length
    await pay.getByRole('button', { name: 'Record the payment' }).click()
    const said = pay.getByRole('alert').filter({ hasText: 'The payment request got no answer' })
    await expect(said).toContainText('could not be read again to check, so the payment may or may not have been recorded')
    expect(reads.length - before, 'the settlement was read once to check, and not again').toBe(1)
    expect(posts, 'the payment was sent once').toHaveLength(1)
    await expect(pay).toBeVisible()
    await expect(pay.getByRole('button', { name: 'Record the payment' })).toBeEnabled()
    await expect(toast(page, /was recorded|did not arrive/)).toHaveCount(0)
    await shot(page, 'payment-no-answer-no-check')
    // The road is clear again; the second press is refused because it is recorded, and the page shows that payment.
    await page.unroute(gate)
    await page.unroute(one)
    expected = new Set([409])
    await pay.getByRole('button', { name: 'Record the payment' }).click()
    await expect(pay).toBeHidden({ timeout: 20_000 })
    await expect(sheet.getByText('The payment of this settlement is already recorded.')).toBeVisible()
    const box = sheet.locator('section[aria-labelledby="set-payment"]')
    await expect(box).toContainText(reference)
    expect(posts, 'two requests were sent and only the first was taken').toHaveLength(2)
    const now = ok(await call(admin(), 'GET', `/hrms/settlements/${f.setId}`))
    expect(now.status).toBe('paid')
    expect(now.payment.reference).toBe(reference)
  } finally {
    expected = new Set()
    page.off('request', onReq)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  }
})

test('the last step of an exit whose settlement was closed with nothing paid does not say that it is paid', async () => {
  const f = await leaver('Closed Last')
  await settlement(f, { deduct: 90000, pay: true })
  const page = admin().page
  const seen: unknown[] = []
  try {
    // The case as the server has it, with the rest of what closing waits for made true (the last day has come, the clearance is done, both letters are
    // released), so that the last step offers itself: what it says of the settlement is what is being looked at.
    await page.route((url) => url.pathname === `/api/v1/hrms/exits/${f.caseId}`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const res = await route.fetch()
      const json = await res.json()
      seen.push(json.data.settlement)
      json.data.notice.daysLeft = 0
      for (const i of json.data.clearance.items) i.status = 'cleared'
      json.data.letters.released = true
      return route.fulfill({ status: res.status(), headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) })
    })
    await page.goto(`/hrms/exits?exit=${f.caseId}`)
    const panel = sheetOf(page, f.caseNo)
    await expect(panel.getByText('Everything is done')).toBeVisible({ timeout: 45_000 })
    expect(seen[0], 'what the server says of the settlement of this case').toMatchObject({ registered: true, state: 'paid', paid: true, label: 'Closed, nothing paid' })
    await panel.getByRole('button', { name: /^Complete the exit/ }).click()
    const dlg = sheetOf(page, 'Complete the exit')
    const done = dlg.getByText('Everything is done', { exact: true }).locator('xpath=..')
    await expect(done).toContainText('the full and final settlement is closed.')
    await expect(done).not.toContainText(/settlement is paid/)
    await shot(page, 'complete-dialog-closed')
    await dlg.getByRole('button', { name: 'Cancel' }).click()
    await expect(dlg).toBeHidden()
    // A dialog opened from the panel gives focus back to the button that opened it, though the panel is still open under it.
    await expect(panel.getByRole('button', { name: /^Complete the exit/ }), 'focus is back on the button that opened the dialog').toBeFocused()
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  }
})

test('an exit interview refused as changed: the refusal is shown where the person is working (the Save button is far from the top of the panel), and what was typed stays', async () => {
  const f = await leaver('Interview View')
  const api = `/hrms/exits/${f.caseId}/interview`
  ok(await call(hr(), 'PUT', api, { experience: 'Words from the first person' }))
  const page = admin().page
  await page.goto(`/hrms/exits/interviews?case=${f.caseId}`)
  const sheet = sheetOf(page, `Exit interview: ${f.caseNo}`)
  const box = sheet.getByLabel('Their experience of working here')
  await expect(box).toHaveValue('Words from the first person', { timeout: 45_000 })
  // Another screen saves the same box while this one is open; this one types into it and goes to its Save button, at the bottom of the panel.
  ok(await call(hr(), 'PUT', api, { experience: 'Second words, from the other screen' }))
  await box.fill('Words typed on the older page')
  const save = sheet.getByRole('button', { name: 'Save', exact: true })
  await save.scrollIntoViewIfNeeded()
  expected = new Set([409])
  try {
    await save.click()
    const alert = sheet.getByRole('alert').filter({ hasText: 'The interview changed' })
    await expect(alert).toBeVisible()
    await expect(alert, 'the refusal is on screen').toBeInViewport()
    await shot(page, 'interview-stale-in-view', alert)
  } finally {
    expected = new Set()
  }
  await expect(box).toHaveValue('Words typed on the older page')
  expect(ok(await call(hr(), 'GET', api)).interview.experience, 'the older page wrote nothing').toBe('Second words, from the other screen')
})

test('the steps, the history and the list of what is left write every day in words, never as 2027-01-29', async () => {
  const f = await leaver('Words Days', 28)
  // The notice is cut by two weeks, so that the history holds the day it was and the day it became.
  ok(await call(admin(), 'POST', `/hrms/exits/${f.caseId}/waive-notice`, { newLastDay: addDays(T.today, 14), reason: 'The work was handed over early, the team is covered' }))
  const page = admin().page
  const iso = /\b\d{4}-\d{2}-\d{2}\b/
  const day = '\\d{1,2} [A-Za-z]{3,9} \\d{4}'
  try {
    // As in the test above, the page is told that the last day has come, the clearance is done, both letters are out and there is no settlement to wait for, so that the last
    // step offers itself and the server has to refuse it: what it lists as left, in its own words, is what is looked at.
    await page.route((url) => url.pathname === `/api/v1/hrms/exits/${f.caseId}`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const res = await route.fetch()
      const json = await res.json()
      json.data.notice.daysLeft = 0
      for (const i of json.data.clearance.items) i.status = 'cleared'
      json.data.letters.released = true
      json.data.settlement.registered = false
      return route.fulfill({ status: res.status(), headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) })
    })
    await page.goto(`/hrms/exits?exit=${f.caseId}`)
    const panel = sheetOf(page, f.caseNo)
    const steps = panel.getByRole('list', { name: 'The twelve steps of the exit' })
    const history = panel.getByRole('list', { name: 'History of the case' })
    await expect(steps).toBeVisible({ timeout: 45_000 })
    await expect(steps).toContainText(new RegExp(`Last working day ${day}: 14 days left \\(notice waived\\)`))
    await expect(history).toContainText(new RegExp(`last working day proposed ${day}`))
    await expect(history).toContainText(new RegExp(`approved the resignation: last working day ${day}`))
    await expect(history).toContainText(new RegExp(`waived the notice: last working day ${day} becomes ${day}`))
    expect(await panel.innerText(), `the panel of ${f.caseNo} writes a day as year-month-day`).not.toMatch(iso)
    await shot(page, 'case-days-in-words', steps)

    // The last step: the server refuses, because the last day has not come and the clearance is not done, and the dialog lists what is left as the server wrote it.
    await panel.getByRole('button', { name: /^Complete the exit/ }).click()
    const dlg = sheetOf(page, 'Complete the exit')
    await dlg.getByRole('button', { name: 'Complete the exit and switch off sign-in' }).click()
    const question = sheetOf(page, new RegExp(`^Switch off .*'s sign-in and complete ${f.caseNo}\\?`))
    expected = new Set([409])
    await question.getByRole('button', { name: 'Yes, complete the exit' }).click()
    const left = dlg.getByRole('list', { name: 'What is not done yet' })
    await expect(left).toContainText(new RegExp(`The last working day \\(${day}\\) has not come yet`))
    expect(await dlg.innerText(), 'the list of what is left writes a day as year-month-day').not.toMatch(iso)
    await shot(page, 'complete-dialog-left-in-words', left)
    await dlg.getByRole('button', { name: 'Cancel' }).click()
    await expect(dlg).toBeHidden()
    expect(ok(await call(admin(), 'GET', `/hrms/exits/${f.caseId}`)).status, 'the refused step closed nothing').toBe('approved')
  } finally {
    expected = new Set()
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  }
})

test('a reading of the settlement asked for before a step and answered after it does not lay the older settlement over the answer of the step', async () => {
  const f = await leaver('Late Read')
  await settlement(f, { verifiedOnly: true })
  const page = admin().page
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  let taken = 0
  try {
    await page.goto(`/hrms/settlements?settlement=${f.setId}`)
    const sheet = sheetOf(page, f.setNo!)
    await expect(sheet.getByRole('heading', { name: 'Totals' })).toBeVisible({ timeout: 45_000 })
    await expect(sheet.getByText('Verified, waiting for HR approval', { exact: true }).first()).toBeVisible()
    // From here a reading is answered only when the test lets it go, and with what the server held when it was asked (the settlement before the approval).
    await page.route((url) => url.pathname === `/api/v1/hrms/settlements/${f.setId}`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      taken++
      const res = await route.fetch()
      await gate
      return route.fulfill({ response: res })
    })
    await sheet.getByRole('button', { name: /^Read again/ }).click()
    await expect.poll(() => taken, { message: 'the reading is on its way' }).toBe(1)
    // The approval is given while that reading is still on its way.
    await sheet.getByRole('button', { name: 'Give the HR approval' }).click()
    await sheetOf(page, 'Give the HR approval?').getByRole('button', { name: 'Give the HR approval' }).click()
    await expect(toast(page, 'The HR approval was recorded.')).toBeVisible({ timeout: 45_000 })
    await expect(sheet.getByText('HR approved, waiting for the Super Admin', { exact: true }).first()).toBeVisible()
    // The late reading now arrives, holding the settlement as it was before the approval. The panel keeps what the approval gave.
    release()
    await page.waitForTimeout(2000)
    await expect(sheet.getByText('HR approved, waiting for the Super Admin', { exact: true }).first(), 'the approval is still on the panel after the late reading').toBeVisible()
    await expect(sheet.getByText('Verified, waiting for HR approval', { exact: true })).toHaveCount(0)
    await expect(sheet.getByRole('button', { name: 'Give the HR approval' })).toHaveCount(0)
    await shot(page, 'late-reading-after-approval')
    expect(ok(await call(admin(), 'GET', `/hrms/settlements/${f.setId}`)).status).toBe('hr_approved')
  } finally {
    release()
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  }
})

test('a reading of the exit case asked for before a step and answered after it does not lay the older case over the answer of the step', async () => {
  const f = await leaver('Late Case', 0, 'recorded')
  const page = admin().page
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  let taken = 0
  try {
    await page.goto(`/hrms/exits?exit=${f.caseId}`)
    const panel = sheetOf(page, f.caseNo)
    await expect(panel.getByRole('list', { name: 'The twelve steps of the exit' })).toBeVisible({ timeout: 45_000 })
    await expect(panel).toHaveAccessibleDescription(/ · Recorded$/)
    // From here a reading is answered only when the test lets it go, and with what the server held when it was asked (the case before the review).
    await page.route((url) => url.pathname === `/api/v1/hrms/exits/${f.caseId}`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      taken++
      const res = await route.fetch()
      await gate
      return route.fulfill({ response: res })
    })
    await panel.getByRole('button', { name: /^Read the case again/ }).click()
    await expect.poll(() => taken, { message: 'the reading is on its way' }).toBe(1)
    // The review is recorded while that reading is still on its way.
    await panel.getByRole('button', { name: 'Review', exact: true }).click()
    await sheetOf(page, 'Review the resignation').getByRole('button', { name: 'Mark it as reviewed' }).click()
    await expect(toast(page, `Reviewed ${f.caseNo}.`)).toBeVisible({ timeout: 45_000 })
    await expect(panel).toHaveAccessibleDescription(/ · Reviewed, awaiting approval$/)
    // The late reading now arrives, holding the case as it was before the review. The panel keeps what the review gave.
    release()
    await page.waitForTimeout(2000)
    await expect(panel, 'the review is still on the panel after the late reading').toHaveAccessibleDescription(/ · Reviewed, awaiting approval$/)
    await expect(panel.getByRole('button', { name: 'Review', exact: true })).toHaveCount(0)
    await expect(panel.getByRole('button', { name: 'Approve', exact: true })).toBeVisible()
    await shot(page, 'late-case-after-review')
    expect(ok(await call(admin(), 'GET', `/hrms/exits/${f.caseId}`)).status).toBe('under_review')
  } finally {
    release()
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  }
})
