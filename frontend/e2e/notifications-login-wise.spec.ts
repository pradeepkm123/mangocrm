import type { Browser, BrowserContext, Page } from '@playwright/test'
import { test, expect, signIn, PASSWORD } from './fixtures'

/**
 * Notifications are received by account login, and only by it (docs/modules/notifications.md).
 * A lead given to Sales staff is told, live and in the bell, to that login alone; a login that may not read leads (Support staff) and
 * a vendor's portal login hear nothing of it, not even that a lead changed. Taking the permission away takes the notice out of the
 * bell. The next login on the same browser starts from nothing (no bell, no counts, no live connection of the one before), and
 * switching a login off closes its open connection. The tests share their browsers (one sign-in per person).
 */

const API = `${process.env.API_URL || 'http://localhost:4000'}/api/v1`
const stamp = () => String(Date.now() % 1_000_000)

type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; data: any }>
/** The Super Admin's own requests, to make things happen the way another person's work would. */
async function adminApi(): Promise<Call> {
  if (!PASSWORD) throw new Error('Set E2E_PASSWORD to the backend DEMO_PASSWORD')
  const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'crm' }
  const login = await fetch(`${API}/auth/login`, { method: 'POST', headers, body: JSON.stringify({ email: 'admin@demo.local', password: PASSWORD }) })
  const token = (await login.json()).data.accessToken as string
  return async (method, path, body) => {
    const r = await fetch(`${API}${path}`, { method, headers: { ...headers, Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, data: (await r.json().catch(() => ({}))).data }
  }
}

/** Any login's own requests (its own sign-in), to read what its screen is told the way its screen reads it. */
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

type Who = { ctx: BrowserContext; page: Page; frames: string[]; sockets: { closed: boolean }[]; lists: string[] }
/** What a browser is told over its live connection (every frame), each connection it opened, and every bell list it loaded. */
async function watch(ctx: BrowserContext): Promise<Who> {
  // The web fonts of index.html come from Google and block the page until they arrive: a machine whose network is slow or filtered stalls
  // every page load (a 30 s hook runs out on the first sign-in), so they are not asked for (the page falls back to its system font).
  await ctx.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
  // The month-end backup reminder opens a dialog over an admin's page in the first days of a month; say "later" up front.
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  const page = await ctx.newPage()
  const w: Who = { ctx, page, frames: [], sockets: [], lists: [] }
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/socket.io/')) return
    const s = { closed: false }
    w.sockets.push(s)
    ws.on('framereceived', (f) => w.frames.push(String(f.payload)))
    ws.on('close', () => { s.closed = true })
  })
  page.on('response', async (r) => {
    if (r.request().method() === 'GET' && new URL(r.url()).pathname.endsWith('/api/v1/notifications')) w.lists.push(await r.text().catch(() => ''))
  })
  return w
}
async function person(browser: Browser, email: string): Promise<Who> {
  const w = await watch(await browser.newContext())
  await signIn(w.page, email)
  return w
}

const bell = (page: Page) => page.getByRole('button', { name: /^Notifications/ })
/** Closes the pop-ups on a page: they sit over the top bar, and a page in a background browser keeps them on screen. */
async function clearToasts(page: Page) {
  const close = page.locator('[data-sonner-toast] [data-close-button]')
  for (let i = 0; i < 30 && (await close.count()) > 0; i++) {
    await close.first().click({ timeout: 2000 }).catch(() => undefined)
    await page.waitForTimeout(150)
  }
}
/** Opens the bell and returns what it holds. */
async function bellText(page: Page) {
  await clearToasts(page)
  await bell(page).click()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  const text = await menu.innerText()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  return text
}
/** Reloads the page and waits until the bell's list has loaded again (its answer is what the bell shows). */
async function reloadBell(w: Who) {
  const before = w.lists.length
  await w.page.reload()
  await expect.poll(() => w.lists.length, { timeout: 20_000 }).toBeGreaterThan(before)
  await expect(bell(w.page)).toBeVisible()
}
const quiet = (ms = 1500) => new Promise((r) => setTimeout(r, ms))
const told = (w: Who, marker: string) => w.frames.some((f) => f.includes(marker))
const heardChange = (w: Who, entity: string) => w.frames.some((f) => f.includes('"changed"') && f.includes(`"entity":"${entity}"`))
const shots = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : undefined)
/** What the app says in place of a page a login may not open (or that does not exist). */
const REFUSED = /You don’t have access to this page|This page is for HR only|Page not found|Not included in your plan|Your role does not include this page/
/** Clicks the bell row with this title and waits for the page it names: it must open, show what the row is about, and not refuse. */
async function openRow(page: Page, title: string, pathStart: string, shows: string | RegExp) {
  await clearToasts(page)
  await bell(page).click()
  await page.getByRole('menuitem').filter({ hasText: title }).first().click()
  await expect(page).toHaveURL((u) => u.pathname.startsWith(pathStart), { timeout: 15_000 })
  // The page itself has loaded (not the one before it, still on screen while the new one's code arrives).
  await page.waitForLoadState('networkidle').catch(() => undefined)
  // What the row is about is in the page's main area, not in a pop-up that says the same.
  await expect(page.locator('main').getByText(shows).first()).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText(REFUSED)).toHaveCount(0)
}
const idOf = async (call: Call, email: string) => {
  const all = (await call('GET', '/users')).data
  return ((Array.isArray(all) ? all : all?.items || []) as { id: string; email: string }[]).find((u) => u.email === email)?.id || ''
}

test.describe.configure({ mode: 'serial' })

let admin: Call
let salesId = ''
const people: Record<string, Who> = {}
let marker = ''

test.beforeAll(async ({ browser }) => {
  admin = await adminApi()
  const all = await admin('GET', '/users')
  const list = (Array.isArray(all.data) ? all.data : all.data?.items || []) as { id: string; email: string }[]
  salesId = list.find((u) => u.email === 'sales@demo.local')?.id || ''
  expect(salesId).not.toBe('')
  for (const [key, email] of [['sales', 'sales@demo.local'], ['staff', 'staff@demo.local'], ['vendor', 'vendor@demo.local']] as const) people[key] = await person(browser, email)
})

test.afterAll(async () => {
  for (const w of Object.values(people)) await w.ctx.close()
})

test('a lead given to Sales staff is told to that login alone, live and in the bell', async () => {
  marker = `Zeta${stamp()}`
  const made = await admin('POST', '/leads', { firstName: marker, assigneeId: salesId })
  expect(made.status).toBe(201)
  const { sales, staff, vendor } = people
  // Live: the pop-up on the person's own screen.
  await expect(sales.page.getByText(marker).first()).toBeVisible({ timeout: 15_000 })
  await shots(sales.page, 'sales-told')
  // The bell holds it for them...
  expect(await bellText(sales.page)).toContain(marker)
  // ...and for nobody else: not Support staff (no leads), not a vendor's portal login.
  await quiet()
  expect(told(sales, marker)).toBe(true)
  expect(told(staff, marker)).toBe(false)
  expect(told(vendor, marker)).toBe(false)
  await expect(staff.page.getByText(marker)).toHaveCount(0)
  await expect(vendor.page.getByText(marker)).toHaveCount(0)
  expect(await bellText(staff.page)).not.toContain(marker)
  expect(await bellText(vendor.page)).not.toContain(marker)
  await shots(staff.page, 'staff-not-told')
  await shots(vendor.page, 'vendor-not-told')
})

test('a login that may not read leads does not even hear that a lead changed', async () => {
  const { sales, staff, vendor } = people
  expect(heardChange(sales, 'lead')).toBe(true)
  expect(heardChange(staff, 'lead')).toBe(false)
  expect(heardChange(vendor, 'lead')).toBe(false)
  // A portal login is in its own room alone: it heard no change of the company's at all.
  expect(vendor.frames.some((f) => f.includes('"changed"'))).toBe(false)
})

test('taking the permission away takes the notice out of the bell', async () => {
  const { sales } = people
  const features = await admin('GET', `/users/${salesId}/features`)
  const effective = features.data.effective as string[]
  expect(effective).toContain('leads.view')
  expect((await admin('PUT', `/users/${salesId}/features`, { permissions: effective.filter((p) => p !== 'leads.view') })).status).toBe(200)
  // The open connection has left the lead room: a change of a lead is no longer heard.
  const before = sales.frames.length
  expect((await admin('POST', '/leads', { firstName: `Yota${stamp()}` })).status).toBe(201)
  await quiet()
  expect(sales.frames.slice(before).some((f) => f.includes('"entity":"lead"'))).toBe(false)
  // The bell does not list what the login may no longer read.
  await reloadBell(sales)
  expect(sales.lists.at(-1)).not.toContain(marker)
  expect(await bellText(sales.page)).not.toContain(marker)
  await shots(sales.page, 'sales-lost-leads')
  // Given back, it is there again.
  expect((await admin('PUT', `/users/${salesId}/features`, { reset: true })).status).toBe(200)
  await reloadBell(sales)
  expect(sales.lists.at(-1)).toContain(marker)
  expect(await bellText(sales.page)).toContain(marker)
})

test('the next login on the same browser starts from nothing', async ({ browser }) => {
  test.setTimeout(90_000) // two sign-ins on one browser
  const shared = await watch(await browser.newContext())
  try {
    await signIn(shared.page, 'sales@demo.local')
    await expect.poll(() => shared.lists.some((l) => l.includes(marker)), { timeout: 20_000 }).toBe(true)
    expect(await bellText(shared.page)).toContain(marker)
    expect(shared.sockets).toHaveLength(1)
    // Sign out from the menu.
    await shared.page.getByRole('button', { name: 'Account menu' }).click()
    await shared.page.getByRole('menuitem', { name: 'Sign out' }).click()
    await shared.page.waitForURL((u) => u.pathname.startsWith('/login'))
    await expect.poll(() => shared.sockets[0].closed).toBe(true)
    shared.lists.length = 0
    shared.frames.length = 0
    // Support staff signs in on the same browser.
    await signIn(shared.page, 'staff@demo.local')
    await expect.poll(() => shared.sockets.length).toBe(2)
    expect(shared.sockets[1].closed).toBe(false)
    await expect.poll(() => shared.lists.length, { timeout: 20_000 }).toBeGreaterThan(0)
    expect(shared.lists.some((l) => l.includes(marker))).toBe(false)
    // The number on the bell is this login's own count (as the server keeps it for this login), not the one of the login before.
    const mine = (await (await apiAs('staff@demo.local'))('GET', '/notifications')).data as { unread: number }
    await expect(bell(shared.page)).toHaveAttribute('aria-label', mine.unread ? `Notifications, ${mine.unread} unread` : 'Notifications')
    expect(await bellText(shared.page)).not.toContain(marker)
    await expect(shared.page.getByText(marker)).toHaveCount(0)
    // A lead given to the first person now is not shown to this one.
    const next = `Xi${stamp()}`
    expect((await admin('POST', '/leads', { firstName: next, assigneeId: salesId })).status).toBe(201)
    await quiet(2500)
    expect(told(shared, next)).toBe(false)
    await expect(shared.page.getByText(next)).toHaveCount(0)
    await shots(shared.page, 'shared-browser-staff')
  } finally {
    await shared.ctx.close()
  }
})

test('switching a login off closes its open connection', async ({ browser }) => {
  const tech = await person(browser, 'tech@demo.local')
  try {
    const list = (await admin('GET', '/users')).data
    const techId = ((Array.isArray(list) ? list : list?.items || []) as { id: string; email: string }[]).find((u) => u.email === 'tech@demo.local')?.id
    expect(techId).toBeTruthy()
    await expect.poll(() => tech.sockets.length).toBe(1)
    expect(tech.sockets[0].closed).toBe(false)
    expect((await admin('PATCH', `/users/${techId}`, { status: 'disabled' })).status).toBe(200)
    await expect.poll(() => tech.sockets[0].closed, { timeout: 15_000 }).toBe(true)
    // It cannot come back on its own: a reload asks for a session the server no longer gives.
    await tech.page.reload()
    await tech.page.waitForURL((u) => u.pathname.startsWith('/login'), { timeout: 20_000 })
    expect((await admin('PATCH', `/users/${techId}`, { status: 'active' })).status).toBe(200)
  } finally {
    await tech.ctx.close()
  }
})

test('a login that is switched off is told nothing meanwhile, and nothing of what it missed when it is switched on again', async () => {
  const techId = await idOf(admin, 'tech@demo.local')
  expect(techId).toBeTruthy()
  const words = `Off${stamp()}`
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  expect((await admin('PATCH', `/users/${techId}`, { status: 'disabled' })).status).toBe(200)
  try {
    // Work given to a login that is off is refused, or kept for nobody: either way no notice is stored for it.
    const given = await admin('POST', '/tasks', { date: today, title: words, assigneeId: techId })
    expect([201, 400, 403, 404, 409, 422]).toContain(given.status)
  } finally {
    expect((await admin('PATCH', `/users/${techId}`, { status: 'active' })).status).toBe(200)
  }
  const bellNow = (await (await apiAs('tech@demo.local'))('GET', '/notifications')).data as { items: { title: string; body?: string }[] }
  expect(JSON.stringify(bellNow.items)).not.toContain(words)
})

test('a permission given while the page is open is heard at once, on the same connection, and not before', async () => {
  const { staff } = people
  const staffId = await idOf(admin, 'staff@demo.local')
  const effective = (await admin('GET', `/users/${staffId}/features`)).data.effective as string[]
  expect(effective).not.toContain('leads.view')
  const sockets = staff.sockets.length
  // Without the permission a change of a lead is not heard.
  const before = staff.frames.length
  expect((await admin('POST', '/leads', { firstName: `Nu${stamp()}` })).status).toBe(201)
  await quiet()
  expect(staff.frames.slice(before).some((f) => f.includes('"entity":"lead"'))).toBe(false)
  // Given the permission, the open connection hears it without signing in again.
  expect((await admin('PUT', `/users/${staffId}/features`, { permissions: [...effective, 'leads.view'] })).status).toBe(200)
  try {
    const from = staff.frames.length
    expect((await admin('POST', '/leads', { firstName: `Mu${stamp()}` })).status).toBe(201)
    await expect.poll(() => staff.frames.slice(from).some((f) => f.includes('"entity":"lead"')), { timeout: 15_000 }).toBe(true)
    expect(staff.sockets).toHaveLength(sockets)
    expect(staff.sockets.at(-1)?.closed).toBe(false)
  } finally {
    expect((await admin('PUT', `/users/${staffId}/features`, { reset: true })).status).toBe(200)
  }
  // Taken away again: silent again.
  const after = staff.frames.length
  expect((await admin('POST', '/leads', { firstName: `Lu${stamp()}` })).status).toBe(201)
  await quiet()
  expect(staff.frames.slice(after).some((f) => f.includes('"entity":"lead"'))).toBe(false)
})

test('a confidential complaint is told to the Super Admin alone, and its words reach nobody, not even as a pop-up', async ({ browser }) => {
  test.setTimeout(90_000) // two more people sign in, and the page of tickets is a heavy one
  const boss = await person(browser, 'admin@demo.local')
  const hr = await person(browser, 'hr@demo.local')
  try {
    const { sales, staff, vendor } = people
    const words = `Hush${stamp()}`
    // Another Sales person sends it (a person may send ten tickets an hour, and Rahul's open page is there to show he is not told).
    const made = await (await apiAs('sales2@demo.local'))('POST', '/hrms/my/feedback', { category: 'harassment', subject: words, description: `${words} happened at the site.` })
    expect(made.status, 'ten tickets an hour is the limit of one person').toBe(201)
    await expect.poll(() => told(boss, 'hrms.grievance.new'), { timeout: 15_000 }).toBe(true)
    await quiet()
    // HR, the sender, Support staff and a vendor's login are told nothing of it.
    for (const w of [hr, sales, staff, vendor]) expect(told(w, 'hrms.grievance.new')).toBe(false)
    // The words of the complaint are in nobody's frames, pop-ups or bell rows, the Super Admin's included.
    for (const w of [boss, hr, sales, staff, vendor]) expect(told(w, words)).toBe(false)
    await expect(boss.page.getByText(words)).toHaveCount(0)
    expect(await bellText(boss.page)).not.toContain(words)
    await shots(boss.page, 'boss-told-confidential')
    // The row in the Super Admin's bell opens a page they may open.
    const row = ((await admin('GET', '/notifications')).data.items as { type: string; title: string; link?: string }[]).find((n) => n.type === 'hrms.grievance.new')
    expect(row?.link).toBeTruthy()
    await openRow(boss.page, row!.title, new URL(row!.link!, 'http://x').pathname, /GRV-\d{4}-\d{4}/)
    expect(await hr.page.getByText(words).count()).toBe(0)
    await quiet(1200)
    await shots(boss.page, 'boss-opened-ticket')
  } finally {
    await boss.ctx.close()
    await hr.ctx.close()
  }
})

test('the row in the bell opens a page the login may open: a lead for Sales, a purchase order for a vendor', async () => {
  const { sales, vendor } = people
  await openRow(sales.page, marker, '/leads/', marker)
  // The company sends the vendor a purchase order: the vendor's portal login is told, and the row opens that order.
  const vendors = (await admin('GET', '/partners/vendors')).data.items as { vendorId: string }[]
  const products = (await admin('GET', '/products?limit=20')).data as { id: string }[]
  const po = await admin('POST', '/procure/orders', { vendorId: vendors[0].vendorId, terms: 'advance', items: [{ productId: products[0].id, qty: 2, unitPrice: 500, gstRate: 18 }] })
  expect(po.status).toBe(201)
  const mine = await apiAs('vendor@demo.local')
  type Row = { type: string; title: string; link?: string }
  const find = async () => ((await mine('GET', '/notifications')).data.items as Row[]).find((n) => n.type === 'portal.order')
  await expect.poll(async () => Boolean(await find()), { timeout: 15_000 }).toBe(true)
  const row = (await find())!
  expect(row.link).toMatch(/^\/portal\//)
  await openRow(vendor.page, row.title, new URL(row.link!, 'http://x').pathname, /PO\/\d{4}-\d{2}\/\d+/)
  await quiet(1200) // the page fades in
  await shots(vendor.page, 'vendor-order-opened')
})
