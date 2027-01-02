import type { APIRequestContext, BrowserContext, Page } from '@playwright/test'
import { test, expect, signIn, PASSWORD } from './fixtures'
import { keepPagesMoving } from './keep-moving'

/**
 * Human Resources, phase H5, closing round: where keyboard focus is once an approval of a settlement is recorded.
 *
 * The long settlement test ("A goes through the three confirmations ...") checks that focus is on a steady button of the panel ("Read again") after the
 * HR approval and again after the Super Admin's approval, each given by a fast double press on the button and on the question's button. That check
 * failed now and then. This spec repeats only that step, on one stack, for a fresh settlement each time (FOCUS_LOOPS of them, 10 by default), and records
 * where focus went and when, so that a failure says what had it. FOCUS_THROTTLE (a number, e.g. 4) slows the browser's processor by that factor, the
 * way a busy machine does, to make a slow render show up. FOCUS_SLOW_CLOSE (milliseconds) makes everything that is closing take that long to leave the
 * page, the way a question does on a slow machine: the answer of the server then comes while the question is still closing.
 *
 * The second block (FOCUS_DIALOGS, 10 by default) repeats another step of the same kind: a dialog of the panel ("Add an earning") is opened, refused for empty
 * boxes and closed with Escape, and focus must be on the button that opened it. Such a dialog is opened from state, has no trigger, and Radix gives focus
 * back to a trigger only, so the panel gives it back itself; every other round the screen is made small and big again before Escape.
 *
 * The leavers are made through the API for the run (a throwaway login each); when the plan has no free seat for one more, the settlement of the last one
 * is cancelled and started again instead. HR (the preparer) never approves: a second HR person gives the HR approval (the Super Admin when the plan has no
 * seat for a second HR login), and the Super Admin the final one.
 */

const LOOPS = Math.max(1, Number(process.env.FOCUS_LOOPS) || 10)
const THROTTLE = Number(process.env.FOCUS_THROTTLE) || 0
const SLOW_CLOSE = Number(process.env.FOCUS_SLOW_CLOSE) || 0
const STEPS = ['attendanceSalary', 'incentivesClaims', 'benefitsDeductions']
const stamp = () => String(Date.now() % 100000)
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`)
  x.setUTCDate(x.getUTCDate() + n)
  return x.toISOString().slice(0, 10)
}

type Who = { ctx: BrowserContext; api: BrowserContext; page: Page; problems: string[]; email: string }
type Res = { status: number; data: any; error?: { message?: string } } // eslint-disable-line @typescript-eslint/no-explicit-any
const who: Record<string, Who> = {}
const tokens: Record<string, string> = {}
const T: Record<string, string> = {}
let last: { userId: string; caseId: string } | null = null
let noSeat = false
let lastSet = ''

async function person(browser: import('@playwright/test').Browser, email: string, withPage = true): Promise<Who> {
  const ctx = await browser.newContext()
  await keepPagesMoving(ctx)
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  if (SLOW_CLOSE) {
    await ctx.addInitScript((ms) => {
      const add = () => { const st = document.createElement('style'); st.textContent = `[data-state=closed] { animation-duration: ${ms}ms !important; }`; document.head.appendChild(st) }
      if (document.head) add()
      else document.addEventListener('DOMContentLoaded', add)
    }, SLOW_CLOSE)
  }
  const page = await ctx.newPage()
  const problems: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', async (r) => { if (r.url().includes('/api/') && r.status() >= 400) problems.push(`http ${r.status()} ${r.request().method()} ${r.url()} ${(await r.text().catch(() => '')).slice(0, 200)}`) })
  if (withPage) await signIn(page, email)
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
const approver = () => who.hr2 ?? who.admin

async function newUser(label: string, roleKey: string, title: string) {
  const roles = ok(await call(admin(), 'GET', '/roles')).roles as { id: string; key: string }[]
  const role = roles.find((r) => r.key === roleKey)
  if (!role) return null
  const n = `${stamp()}${Math.floor(10 + Math.random() * 89)}`
  const email = `focus.e2e.${n}@example.com`
  const r = await call(admin(), 'POST', '/users', { name: `${label} ${n}`, email, roleId: role.id, title, password: PASSWORD })
  return r.status === 201 ? { id: r.data.user.id as string, email } : null
}

/** A leaver with an approved resignation (last working day today) and a settlement that HR has started and confirmed three times. */
async function leaver(): Promise<{ id: string; no: string }> {
  if (!noSeat) {
    const p = await newUser('Focus Leaver', 'sales_executive', 'Sales Executive')
    if (!p) noSeat = true
    else {
      ok(await call(admin(), 'PUT', `/payroll/employees/${p.id}`, {
        joinDate: addDays(T.today, -400),
        salary: { mode: 'monthly', monthly: 24000, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' },
        rules: { freeLeaveDays: 1, freePermissions: 2, overtimePerHour: 0 },
      }))
      const c = ok(await call(admin(), 'POST', '/hrms/exits', { userId: p.id, resignationDate: addDays(T.today, -2), proposedLastDay: T.today, reasonCategory: 'better_opportunity' }), 201)
      ok(await call(admin(), 'POST', `/hrms/exits/${c.id}/review`, {}))
      ok(await call(admin(), 'POST', `/hrms/exits/${c.id}/approve`, { confirmedLastDay: T.today }))
      last = { userId: p.id, caseId: c.id }
    }
  }
  if (noSeat) {
    test.skip(!last, 'The plan has no free seat for a leaver')
    if (lastSet) ok(await call(hr(), 'POST', `/hrms/settlements/${lastSet}/cancel`, { reason: 'Started again for the focus check' }))
  }
  const caseId = last!.caseId
  const s = ok(await call(hr(), 'POST', `/hrms/exits/${caseId}/settlement`, {}), 201)
  lastSet = s.id
  // A line an earlier month's payroll did not pay has to be confirmed by a person: by the API here, with a reason.
  const open = (ok(await call(hr(), 'GET', `/hrms/settlements/${s.id}`)).lines as { key: string; needsConfirmation?: boolean; override?: unknown }[]).filter((l) => l.needsConfirmation && !l.override)
  if (open.length) {
    const v = ok(await call(hr(), 'GET', `/hrms/settlements/${s.id}`)).version
    ok(await call(hr(), 'PUT', `/hrms/settlements/${s.id}/lines`, { version: v, ops: open.map((l) => ({ op: 'override', key: l.key, amount: 0, reason: 'Paid another way, checked with Finance' })) }))
  }
  for (const step of STEPS) ok(await call(hr(), 'POST', `/hrms/settlements/${s.id}/verify`, { step, version: ok(await call(hr(), 'GET', `/hrms/settlements/${s.id}`)).version }))
  return { id: s.id, no: s.settlementNo }
}

/** Records, every few milliseconds, what has focus (and whether "Read again" can take it), so a failure says where focus went and when. */
/** What the page sent for the step and when the answer came, on the same clock as the focus trace (milliseconds from the start of it). */
const watchNetwork = (page: Page) => {
  const t0 = Date.now()
  const log: string[] = []
  const at = () => `${Date.now() - t0} ms`
  const mine = (u: string) => /\/hrms\/settlements\/[a-f0-9]{24}(\/(hr-approve|approve))?(\?.*)?$/.test(u)
  const onReq = (r: { method(): string; url(): string }) => { if (mine(r.url())) log.push(`${at()}: sent ${r.method()} ${new URL(r.url()).pathname.split('/').slice(-1)[0]}`) }
  const onRes = (r: { status(): number; url(): string; request(): { method(): string } }) => { if (mine(r.url())) log.push(`${at()}: answered ${r.request().method()} ${new URL(r.url()).pathname.split('/').slice(-1)[0]} ${r.status()}`) }
  page.on('request', onReq)
  page.on('response', onRes)
  return { log, stop: () => { page.off('request', onReq); page.off('response', onRes) } }
}
const startTrace = (page: Page, spy = false) => page.evaluate((spyOn) => {
  const w = window as unknown as { __focus: string[]; __timer: number }
  const t0 = performance.now()
  const desc = (e: Element | null) => (!e ? 'nothing' : e === document.body ? 'page body' : `${e.tagName.toLowerCase()}${e.getAttribute('role') ? `[${e.getAttribute('role')}]` : ''} "${(e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 28)}"${e.isConnected ? '' : ' (removed)'}${e.closest('[data-state=closed]') ? ' (closing)' : ''}`)
  let before = ''
  w.__focus = []
  if (spyOn) {
    // Every call that gives focus to something is noted, with what had focus after it.
    const give = HTMLElement.prototype.focus
    HTMLElement.prototype.focus = function (this: HTMLElement, ...args: [FocusOptions?]) {
      give.apply(this, args)
      w.__focus.push(`${Math.round(performance.now() - t0)} ms: focus() on ${desc(this)}, disabled ${String((this as HTMLButtonElement).disabled)}; focus is now on ${desc(document.activeElement)}`)
    }
  }
  w.__timer = window.setInterval(() => {
    const read = document.querySelector<HTMLButtonElement>('[role=dialog] button[aria-label^="Read again"]')
    const now = `${desc(document.activeElement)} | Read again ${read ? (read.disabled ? 'disabled' : 'enabled') : 'not there'} | question ${document.querySelector('[role=alertdialog]') ? 'open' : 'closed'}`
    if (now !== before) { w.__focus.push(`${Math.round(performance.now() - t0)} ms: ${now}`); before = now }
  }, 8)
}, spy)
const stopTrace = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __focus: string[]; __timer: number }
  clearInterval(w.__timer)
  return w.__focus
})

const sheetOf = (page: Page, title: string | RegExp) => page.getByRole('dialog', { name: title })
const ask = (page: Page, title: string | RegExp) => page.getByRole('alertdialog').or(page.getByRole('dialog', { name: title }))
const toast = (page: Page, text: string | RegExp) => page.locator('[data-sonner-toast]').filter({ hasText: text })

/** The step as the long test does it: a fast double press on the button, and on the question's button. Focus must end on "Read again". */
async function approveBy(w: Who, s: { id: string; no: string }, button: string, said: string) {
  const { page } = w
  await page.goto(`/hrms/settlements?settlement=${s.id}`)
  const sheet = sheetOf(page, s.no)
  await expect(sheet).toBeVisible({ timeout: 45_000 })
  await expect(sheet.getByRole('heading', { name: 'Totals' })).toBeVisible({ timeout: 30_000 })
  await expect(sheet.getByRole('button', { name: button })).toBeEnabled()
  const net = watchNetwork(page)
  await startTrace(page)
  let trace: string[] = []
  try {
    await sheet.getByRole('button', { name: button }).dblclick()
    const q = ask(page, `${button}?`)
    await expect(q).toBeVisible()
    await q.getByRole('button', { name: button }).dblclick()
    // The answer of the server is waited for as long as a slow machine needs: this spec is about where focus goes once it has come.
    await expect(toast(page, said)).toBeVisible({ timeout: 30_000 })
    await expect(sheet).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`settlement=${s.id}$`))
    await expect(sheet.getByRole('button', { name: /^Read again/ })).toBeFocused({ timeout: 8000 })
    // And it stays there: nothing takes focus away a moment later.
    await page.waitForTimeout(600)
    await expect(sheet.getByRole('button', { name: /^Read again/ })).toBeFocused()
  } catch (e) {
    trace = await stopTrace(page).catch(() => [])
    throw new Error(`${(e as Error).message}\nFocus, from the second press of the button:\n${trace.join('\n')}\nWhat the page sent (from the start of the page's wait):\n${net.log.join('\n')}`)
  } finally {
    net.stop()
  }
  trace = await stopTrace(page)
  console.log(`${button}: ${s.no}\n  ${trace.join('\n  ')}`)
}

test.describe.configure({ mode: 'serial', timeout: 240_000 })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000)
  who.hr = await person(browser, 'hr@demo.local', false)
  who.admin = await person(browser, 'admin@demo.local')
  T.today = ok(await call(admin(), 'GET', '/hrms/settlements?limit=1')).today
  expect(T.today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  const second = await newUser('Second HR', 'hr', 'HR Executive')
  if (second) who.hr2 = await person(browser, second.email)
  if (THROTTLE > 1) {
    for (const w of [approver(), admin()]) await (await w.ctx.newCDPSession(w.page)).send('Emulation.setCPUThrottlingRate', { rate: THROTTLE })
  }
})
test.afterAll(async () => {
  const bad = Object.entries(who).flatMap(([name, w]) => w.problems.map((p) => `${name}: ${p}`))
  await Promise.all(Object.values(who).flatMap((w) => [w.ctx.close(), w.api.close()]))
  expect(bad, bad.join('\n')).toEqual([])
})

for (let i = 1; i <= LOOPS; i++) {
  test(`approval ${i} of ${LOOPS}: focus is on "Read again" after the HR approval and after the final approval`, async () => {
    const s = await leaver()
    await approveBy(approver(), s, 'Give the HR approval', 'The HR approval was recorded. It now waits for the Super Admin.')
    await approveBy(admin(), s, 'Give the final approval', 'The Super Admin’s approval was recorded. The payment can be recorded now.')
  })
}

// ----- A dialog opened from the panel gives focus back to the button that opened it -----
const DIALOGS = Math.max(0, Number(process.env.FOCUS_DIALOGS ?? 10))
let draft: { id: string; no: string } | null = null
/** A settlement HR has started and nobody has confirmed: its lines can be edited. */
async function draftSettlement() {
  if (draft) return draft
  const p = await newUser('Focus Draft', 'sales_executive', 'Sales Executive')
  test.skip(!p, 'The plan has no free seat for a leaver')
  ok(await call(admin(), 'PUT', `/payroll/employees/${p!.id}`, {
    joinDate: addDays(T.today, -400),
    salary: { mode: 'monthly', monthly: 24000, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' },
    rules: { freeLeaveDays: 1, freePermissions: 2, overtimePerHour: 0 },
  }))
  const c = ok(await call(admin(), 'POST', '/hrms/exits', { userId: p!.id, resignationDate: addDays(T.today, -2), proposedLastDay: T.today, reasonCategory: 'better_opportunity' }), 201)
  ok(await call(admin(), 'POST', `/hrms/exits/${c.id}/review`, {}))
  ok(await call(admin(), 'POST', `/hrms/exits/${c.id}/approve`, { confirmedLastDay: T.today }))
  const s = ok(await call(hr(), 'POST', `/hrms/exits/${c.id}/settlement`, {}), 201)
  draft = { id: s.id, no: s.settlementNo }
  return draft
}

for (let i = 1; i <= DIALOGS; i++) {
  // Every other round the screen is made small and big again before Escape, as the long test's screenshots do.
  const flip = i % 2 === 0
  test(`dialog ${i} of ${DIALOGS}${flip ? ' (the screen is resized first)' : ''}: Escape gives focus back to the button that opened it`, async () => {
    const d = await draftSettlement()
    const { page } = admin()
    await page.goto(`/hrms/settlements?settlement=${d.id}`)
    const sheet = sheetOf(page, d.no)
    await expect(sheet).toBeVisible({ timeout: 45_000 })
    await expect(sheet.getByRole('heading', { name: 'Totals' })).toBeVisible({ timeout: 30_000 })
    const add = sheet.getByRole('button', { name: 'Add an earning' })
    await startTrace(page, true)
    let trace: string[] = []
    try {
      await add.click()
      const dlg = sheetOf(page, 'Add an earning')
      await dlg.getByRole('button', { name: 'Add the line' }).click()
      await expect(dlg.getByText('Choose what the line is for')).toBeVisible()
      if (flip) {
        await page.setViewportSize({ width: 390, height: 844 })
        await page.waitForTimeout(500)
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.waitForTimeout(50)
      }
      await page.keyboard.press('Escape')
      await expect(dlg).toBeHidden()
      await expect(add).toBeFocused({ timeout: 8000 })
    } catch (e) {
      trace = await stopTrace(page).catch(() => [])
      throw new Error(`${(e as Error).message}\nFocus:\n${trace.join('\n')}`)
    }
    trace = await stopTrace(page)
    console.log(`dialog ${i}: ${trace.join(' | ')}`)
  })
}
