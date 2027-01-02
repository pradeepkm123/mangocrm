import type { Browser, BrowserContext, Page } from '@playwright/test'
import { test, expect, signIn, PASSWORD } from './fixtures'

/**
 * The people side of the CRM tells each login what is its own, and nothing else (docs/modules/hr.md, "Who is told what"):
 * a leave request pops up, live and in the bell, for the people who decide it, and its answer for the person who asked; company news
 * and special leave reach employees; an exit is HR's. A vendor's portal login hears none of it, and an employee hears only what is
 * theirs. HR's own screens say only what happened: an advance to a login that may not read salary says it was not notified.
 * The tests share their browsers (one sign-in per person: 30 in 15 minutes).
 */

const API = `${process.env.API_URL || 'http://localhost:4000'}/api/v1`
const stamp = () => String(Date.now() % 1_000_000)

type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; data: any }>
/** A login's own requests, to make things happen the way that person's work would. */
async function apiAs(email: string): Promise<Call> {
  if (!PASSWORD) throw new Error('Set E2E_PASSWORD to the backend DEMO_PASSWORD')
  const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'crm' }
  const login = await fetch(`${API}/auth/login`, { method: 'POST', headers, body: JSON.stringify({ email, password: PASSWORD }) })
  const token = (await login.json()).data.accessToken as string
  return async (method, path, body) => {
    const r = await fetch(`${API}${path}`, { method, headers: { ...headers, Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, data: (await r.json().catch(() => ({}))).data }
  }
}

type Who = { ctx: BrowserContext; page: Page; frames: string[] }
/** What a browser is told over its live connection (every frame). */
async function person(browser: Browser, email: string): Promise<Who> {
  const ctx = await browser.newContext()
  // The month-end backup reminder opens a dialog over the Super Admin's page in the first days of a month; say "later" up front.
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  const page = await ctx.newPage()
  const w: Who = { ctx, page, frames: [] }
  page.on('websocket', (ws) => {
    if (ws.url().includes('/socket.io/')) ws.on('framereceived', (f) => w.frames.push(String(f.payload)))
  })
  await signIn(page, email)
  return w
}

const bell = (page: Page) => page.getByRole('button', { name: /^Notifications/ })
/** Opens the bell and returns what it holds. */
async function bellText(page: Page) {
  // A pop-up sits over the bell for a few seconds, and stays while the pointer is on it: take the pointer away and let it go.
  await page.mouse.move(0, 300)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 20_000 })
  await bell(page).click()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  const text = await menu.innerText()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  return text
}
const quiet = (ms = 1500) => new Promise((r) => setTimeout(r, ms))
const told = (w: Who, marker: string) => w.frames.some((f) => f.includes(marker))
/** The type of every notification the browser was sent live. */
const typesOf = (w: Who) =>
  w.frames.flatMap((f) => {
    const m = /^42\d*(\[.*\])$/s.exec(f)
    if (!m) return []
    try {
      const [event, n] = JSON.parse(m[1]) as [string, { type?: string }]
      return event === 'notification' && n.type ? [n.type] : []
    } catch { return [] }
  })
/** A picture of the page once its pop-ups and dialogs have settled (they fade in). */
async function shots(page: Page, name: string) {
  if (!process.env.SHOTS) return
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })
}
const ymd = (n: number) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10)
/** The first Tuesday to Thursday on or after `n` days from today (leave on a week-off or a holiday is not leave). */
const workday = (n: number) => { let d = n; while (![2, 3, 4].includes(new Date(`${ymd(d)}T12:00:00Z`).getUTCDay())) d += 1; return ymd(d) }

test.describe.configure({ mode: 'serial', timeout: 120_000 })

let hrApi: Call
let adminApi: Call
let salesApi: Call
type Member = { id: string; name: string; email: string }
let team: Member[] = []
const people: Record<string, Who> = {}
const marker = `Zeta${stamp()}`
const member = (email: string) => team.find((u) => u.email === email)!

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  ;[hrApi, adminApi, salesApi] = [await apiAs('hr@demo.local'), await apiAs('admin@demo.local'), await apiAs('sales@demo.local')]
  team = (await adminApi('GET', '/users')).data as Member[]
  for (const [key, email] of [['hr', 'hr@demo.local'], ['sales', 'sales@demo.local'], ['staff', 'staff@demo.local'], ['vendor', 'vendor@demo.local']] as const) people[key] = await person(browser, email)
})

test.afterAll(async () => {
  for (const w of Object.values(people)) await w.ctx.close()
})

test('a leave request pops up for HR live and waits in HR’s bell; the answer goes to the person who asked; nobody else hears of either', async () => {
  const leaveType = (await hrApi('GET', '/attendance/settings')).data.leaveTypes[0].name as string
  const made = await salesApi('POST', '/leave', { kind: 'leave', leaveType, from: workday(45), reason: `${marker} family function` })
  expect(made.status).toBe(201)
  const { hr, sales, staff, vendor } = people
  const popup = hr.page.getByRole('dialog').filter({ hasText: marker })
  await expect(popup).toBeVisible({ timeout: 15_000 })
  await expect(popup).toContainText('New request')
  await shots(hr.page, 'hr-request-popup')
  // "Later" leaves it unread in the bell.
  await popup.getByRole('button', { name: 'Later' }).click()
  await expect(popup).toBeHidden()
  expect(await bellText(hr.page)).toContain(marker)
  await quiet()
  expect(told(hr, marker)).toBe(true)
  // Not the person who asked, not an employee who decides nothing, not a vendor's portal login.
  for (const other of [sales, staff, vendor]) {
    expect(told(other, marker)).toBe(false)
    await expect(other.page.getByText(marker)).toHaveCount(0)
    expect(await bellText(other.page)).not.toContain(marker)
  }
  await shots(staff.page, 'staff-no-request')
  // The answer is for the person who asked.
  const answer = `${marker} approved`
  expect((await hrApi('POST', `/leave/${made.data.id}/decide`, { status: 'approved', note: answer })).status).toBe(200)
  await expect(sales.page.getByText(answer).first()).toBeVisible({ timeout: 15_000 })
  await shots(sales.page, 'sales-answer')
  expect(await bellText(sales.page)).toContain(answer)
  await quiet()
  expect(told(staff, answer)).toBe(false)
  expect(told(vendor, answer)).toBe(false)
  await expect(staff.page.getByText(answer)).toHaveCount(0)
})

test('company news reaches every employee live and in the bell, and never a vendor’s portal login', async () => {
  const title = `News ${marker}`
  const made = await hrApi('POST', '/hrms/announcements', { title, body: 'The office opens at nine.', category: 'company_news', publish: 'now' })
  expect(made.status).toBe(201)
  const { staff, sales, vendor } = people
  for (const employee of [staff, sales]) await expect(employee.page.getByText(title).first()).toBeVisible({ timeout: 15_000 })
  await shots(staff.page, 'staff-news')
  for (const employee of [staff, sales]) expect(await bellText(employee.page)).toContain(title)
  await quiet()
  expect(told(vendor, title)).toBe(false)
  await expect(vendor.page.getByText(title)).toHaveCount(0)
  expect(await bellText(vendor.page)).not.toContain(title)
  await shots(vendor.page, 'vendor-no-news')
})

test('an exit is HR’s to read: the pop-up carries its title alone, the bell holds the text, and an employee or a vendor hears nothing', async () => {
  let leaver: Member | undefined
  for (const key of ['sales2', 'anand', 'vignesh', 'dinesh', 'marketing']) {
    const candidate = team.find((u) => u.email === `${key}@demo.local`)
    if (!candidate) continue
    const r = await adminApi('POST', '/hrms/exits', { userId: candidate.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity' })
    if (r.status === 201) { leaver = candidate; break }
  }
  expect(leaver, 'someone without an open exit to record').toBeTruthy()
  const { hr, staff, sales, vendor } = people
  const toast = hr.page.locator('[data-sonner-toast]').filter({ hasText: 'A resignation was recorded' })
  await expect(toast).toBeVisible({ timeout: 15_000 })
  // The screen is seen by anyone looking at it: it names nobody.
  await expect(toast).not.toContainText(leaver!.name)
  await shots(hr.page, 'hr-exit-toast')
  const text = await bellText(hr.page)
  expect(text).toMatch(/resignation/i)
  expect(text).toContain(leaver!.name)
  await quiet()
  for (const other of [staff, sales, vendor]) {
    expect(typesOf(other).some((t) => t.startsWith('hrms.exit'))).toBe(false)
    expect(await bellText(other.page)).not.toMatch(/resignation/i)
  }
})

test('giving an advance says only what happened: told in the app, or not told when the login may not read salary', async () => {
  const { hr, staff } = people
  const give = async (id: string, amount: string) => {
    await hr.page.goto('/payroll?tab=advances')
    await hr.page.getByRole('button', { name: 'Give advance', exact: true }).click()
    const dialog = hr.page.getByRole('dialog', { name: 'Give advance' })
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('Person').selectOption(id)
    await dialog.getByLabel('Amount (₹)').fill(amount)
    await shots(hr.page, `hr-advance-dialog-${amount}`)
    await dialog.getByRole('button', { name: 'Give advance' }).click()
  }
  await give(member('staff@demo.local').id, '517')
  await expect(hr.page.getByText('has been notified in the app.').first()).toBeVisible({ timeout: 15_000 })
  await shots(hr.page, 'hr-advance-told')
  await expect.poll(() => typesOf(staff).includes('advance.given'), { timeout: 15_000 }).toBe(true)
  expect(await bellText(staff.page)).toMatch(/Advance of .*517 given/)
  // The permission to open salary pages is taken away from the person; the same advance now says it did not reach them.
  const selvi = member('selvi@demo.local')
  const features = await adminApi('GET', `/users/${selvi.id}/features`)
  const without = (features.data.effective as string[]).filter((p) => p !== 'payroll.self')
  expect((await adminApi('PUT', `/users/${selvi.id}/features`, { permissions: without })).status).toBe(200)
  const before = hr.frames.length
  await give(selvi.id, '313')
  await expect(hr.page.getByText(`${selvi.name} was not notified: their login cannot open salary pages.`).first()).toBeVisible({ timeout: 15_000 })
  await shots(hr.page, 'hr-advance-not-told')
  expect(hr.frames.slice(before).some((f) => f.includes('advance.given'))).toBe(false)
  expect((await adminApi('PUT', `/users/${selvi.id}/features`, { reset: true })).status).toBe(200)
})

test('special leave given to everyone says how many were told, and reaches employees, never a vendor', async () => {
  const { hr, staff, vendor } = people
  const reason = `Office pooja ${marker}`
  await hr.page.goto('/holidays')
  await hr.page.getByRole('button', { name: /Give leave \/ permission/ }).click()
  const dialog = hr.page.getByRole('dialog', { name: /Give leave or permission/ })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Date', { exact: true }).fill(workday(60))
  await dialog.getByLabel('Reason (shown to staff)').fill(reason)
  await shots(hr.page, 'hr-special-leave-dialog')
  await dialog.getByRole('button', { name: /Give & notify/ }).click()
  await expect(hr.page.getByText(/Given to \d+ people; they have been notified/).first()).toBeVisible({ timeout: 15_000 })
  await shots(hr.page, 'hr-special-leave')
  await expect.poll(() => told(staff, reason), { timeout: 15_000 }).toBe(true)
  await quiet()
  expect(told(vendor, reason)).toBe(false)
  await expect(vendor.page.getByText(reason)).toHaveCount(0)
})

test('what each login was sent over its live connection in this run: its own, and nothing else', async () => {
  const { hr, sales, staff, vendor } = people
  const heard = { hr: typesOf(hr), sales: typesOf(sales), staff: typesOf(staff), vendor: typesOf(vendor) }
  // The people who decide were asked; the one who published, decided or gave an advance was not told of their own act.
  expect(heard.hr).toEqual(expect.arrayContaining(['leave.request', 'hrms.exit.new', 'leave.company']))
  for (const t of ['leave.approved', 'hrms.announcement', 'advance.given']) expect(heard.hr).not.toContain(t)
  // The person who asked for leave has the answer, the news and the special leave; not the request, the exit or the advance.
  expect(heard.sales).toEqual(expect.arrayContaining(['leave.approved', 'hrms.announcement', 'leave.company']))
  for (const t of ['leave.request', 'hrms.exit.new', 'advance.given']) expect(heard.sales).not.toContain(t)
  // An employee has the news, the advance given to them and the special leave; no request, answer or exit of anyone else.
  expect(heard.staff).toEqual(expect.arrayContaining(['hrms.announcement', 'advance.given', 'leave.company']))
  for (const t of ['leave.request', 'leave.approved', 'hrms.exit.new']) expect(heard.staff).not.toContain(t)
  // A vendor's portal login is sent nothing of the people side.
  expect(heard.vendor.filter((t) => /^(leave|hrms|advance|attendance|payroll|birthday|holiday)\./.test(t))).toEqual([])
})
