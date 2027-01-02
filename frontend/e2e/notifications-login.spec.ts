import type { Browser, BrowserContext, Page, Route } from '@playwright/test'
import { test, expect as baseExpect, signIn, PASSWORD } from './fixtures'
import { installBrowserPush, installPhone, providers, startFcm, startPushService, type Fcm, type Phone, type PushService } from './push-stubs'

/**
 * Assertions wait up to 60 s: these pages share a machine with other test runs (a page that is loaded again can take half a minute to
 * show its first list there, while the server answers in milliseconds), and a notice travels through the server, a live connection and a re-render.
 */
const expect = baseExpect.configure({ timeout: 60_000 })

/**
 * Notifications reach the login they are for, on the screens and on the devices that login uses (docs/modules/notifications.md). The
 * server's rules are tested in the backend (tests/notification-guard.test.js, tests/push-devices.test.js); this file is the other half:
 * what the app does on a browser or a phone that more than one login uses, one after the other or at the same time.
 *
 *  1. Two browsers at once: a to-do for one login is a pop-up, a bell row and a count for that login alone, with the same words in each.
 *  2. The bell's own actions (open a row, mark all read) change the signed-in login's notices and nobody else's.
 *  3. One tab, three sign-ins (sales, finance, sales): no bell row, count, pop-up or live connection of the login before is left for the
 *     next; the connection of the one that left is closed and the next connects with its own token.
 *  4. The HR rule on the screens: an ordinary employee hears company news, event invitations and the answers on their OWN tickets and
 *     nothing of HR's desk; HR hears the tickets; a vendor, distributor or dealer hears none of the HR module's.
 *  5. Links: a row opens a page that login may open; a page it may not open says so plainly, never blank or someone else's data.
 *  6. Partner portal logins have their own bell; staff never see a portal item and the portal never shows a staff one.
 *  7. An end customer's page (/my/..., the service report) does not start the session of whoever used the browser before.
 *  8. A session that ended on the server closes its live connection and leaves no "New request" pop-up, bell row or count for the next
 *     login; a tab never carries on as another login that signed in from a second tab; a live connection refused as expired gets a
 *     fresh token and connects again.
 *  9. Web push and the Android app's push (the stand-ins of e2e/push-stubs.ts, the real app and backend): sign-out hands the device back,
 *     sign-in hands it to the next login, a login's notice never reaches the device of another, and what the person switched off stays off.
 *
 * The push tests need the backend started with the stand-ins' variables (they are skipped, with the reason, without them):
 *     eval "$(node e2e/push-provider-env.mjs)"        # one shell: then start the backend, and run this file from the same shell
 * The tests share their browsers (each person is signed in once), so the file runs in order.
 */

const API = `${process.env.API_URL || 'http://localhost:4000'}/api/v1`
const HEADERS = { 'Content-Type': 'application/json', 'X-Requested-With': 'crm' }
/** A day a few days ahead: a to-do for it is "New task for you" and nothing more (one due today is also "Task due"). */
const soon = () => new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10)
let counter = 0
/** A word no other test's data contains. */
const mark = (word: string) => `${word}${Date.now() % 1_000_000}x${++counter}`
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
/** Waits a little to show that something did NOT happen (after the same thing has reached the login it was for). */
const quiet = (ms = 1500) => pause(ms)

type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; data: any }>
/** A login's own requests, the way another person's work (or the person's other device) would make them. */
async function apiAs(email: string): Promise<Call> {
  if (!PASSWORD) throw new Error('Set E2E_PASSWORD to the backend DEMO_PASSWORD')
  let token = ''
  const signInNow = async () => {
    const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ email, password: PASSWORD }) })
    if (!r.ok) throw new Error(`Could not sign ${email} in over the API (${r.status})`)
    token = (await r.json()).data.accessToken
  }
  await signInNow()
  const go = (method: string, path: string, body?: unknown) => fetch(`${API}${path}`, { method, headers: { ...HEADERS, Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  return async (method, path, body) => {
    let r = await go(method, path, body)
    if (r.status === 401) {
      await signInNow()
      r = await go(method, path, body)
    }
    return { status: r.status, data: (await r.json().catch(() => ({}))).data }
  }
}

type Item = { id: string; type: string; title: string; body?: string; link?: string; readAt?: string | null }
type Notice = { id: string; type: string; title: string; body?: string; link?: string }
type Sock = { userId: string; closed: boolean; frames: string[] }
type Seen = { method: string; path: string; status: number; as?: string; body?: string }
type Who = { email: string; ctx: BrowserContext; page: Page; socks: Sock[]; lists: { items: Item[]; unread: number }[]; seen: Seen[] }

const subOf = (bearer?: string) => {
  try {
    return JSON.parse(Buffer.from(String(bearer).split('.')[1], 'base64url').toString()).sub as string
  } catch {
    return undefined
  }
}

/** What a page is told over its live connections (each one, with the login its token named), every bell list it loaded, every API call it made. */
function watchPage(w: Who, page: Page) {
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/socket.io/')) return
    const s: Sock = { userId: '', closed: false, frames: [] }
    w.socks.push(s)
    ws.on('framesent', (f) => {
      const m = /^40(\{.*\})$/.exec(String(f.payload))
      if (m) s.userId = subOf(JSON.parse(m[1]).token) ?? ''
    })
    ws.on('framereceived', (f) => s.frames.push(String(f.payload)))
    ws.on('close', () => { s.closed = true })
  })
  page.on('response', async (r) => {
    const u = new URL(r.url())
    if (!u.pathname.startsWith('/api/v1/')) return
    const req = r.request()
    const path = u.pathname.slice('/api/v1'.length)
    w.seen.push({ method: req.method(), path, status: r.status(), as: subOf(req.headers().authorization?.replace(/^Bearer /, '')), body: req.postData() ?? undefined })
    if (req.method() === 'GET' && path === '/notifications' && r.ok()) {
      // A page that loads another page while the answer is on its way cannot read it: that is no list, and nothing is recorded for it.
      const list = (await r.json().catch(() => null))?.data
      if (list) w.lists.push(list)
    }
  })
}

/** Waits until the page's newest live connection has been accepted by the server (it is in the login's rooms: what is sent now reaches it). */
const live = (w: Who) => expect.poll(() => w.socks[w.socks.length - 1]?.frames.some((f) => f.startsWith('40{"sid"')), { message: `${w.email}'s live connection is open`, timeout: 45_000 }).toBe(true)

/**
 * A browser of its own. The web fonts of index.html come from Google and block the page until they arrive: a machine whose network is slow
 * or filtered stalls every page load for half a minute, so they are not asked for (the page falls back to its system font).
 */
async function newContext(browser: Browser, options: Parameters<Browser['newContext']>[0] = {}) {
  const ctx = await browser.newContext(options)
  await ctx.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
  await recordToasts(ctx)
  return ctx
}

/**
 * A pop-up shows for a few seconds, and on a busy machine a test can look for it too late. Every page of this file records the text of each
 * pop-up that has ever shown on it (since the page was loaded), so "the screen told them" and "the screen never told them" are both exact.
 */
async function recordToasts(ctx: BrowserContext) {
  await ctx.addInitScript(() => {
    const w = window as unknown as { __toasts: string[] }
    w.__toasts = []
    const seen = new Set<string>()
    setInterval(() => {
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-sonner-toast]'))) {
        const text = el.innerText.trim()
        if (text && !seen.has(text)) {
          seen.add(text)
          w.__toasts.push(text)
        }
      }
    }, 40)
  })
}
const toastsOf = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __toasts?: string[] }).__toasts ?? []).catch(() => [])
/** Waits until a pop-up holding `text` has shown on the page (it may be gone by the time this looks), and returns its whole text. */
async function toasted(page: Page, text: string, timeout = 30_000) {
  let found = ''
  await expect.poll(async () => { found = (await toastsOf(page)).find((t) => t.includes(text)) ?? ''; return found !== '' }, { message: `a pop-up holds "${text}"`, timeout }).toBe(true)
  return found
}
/** The pop-ups the page showed that hold `text` (none, when the screen never told them). */
const toastsWith = async (page: Page, text: string) => (await toastsOf(page)).filter((t) => t.includes(text))

/** A browser of its own with one person signed in (the page is loaded fresh). `prepare` runs before any page exists. */
async function open(browser: Browser, email: string, prepare?: (ctx: BrowserContext) => Promise<void>, options: Parameters<Browser['newContext']>[0] = {}): Promise<Who> {
  const ctx = await newContext(browser, options)
  // The month-end backup reminder opens a dialog over a Super Admin's page in the first days of a month.
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  await prepare?.(ctx)
  const page = await ctx.newPage()
  const w: Who = { email, ctx, page, socks: [], lists: [], seen: [] }
  watchPage(w, page)
  await signIn(page, email)
  await live(w)
  return w
}

/**
 * Every change to a to-do or a document makes each page that shows the dashboard or the to-do list ask for those (heavy) lists again. The
 * eight pages the tests share only read the bell, which every page of the app has, so they wait on Profile (no sign-in or connection is
 * redone): eight pages on the dashboard at once can bury a busy machine in requests, and what the tests wait for then arrives minutes late.
 */
async function waitOnProfile(w: Who) {
  await w.page.waitForURL((u) => !u.pathname.startsWith('/login'))
  await w.page.evaluate(() => { window.history.pushState(null, '', '/profile'); window.dispatchEvent(new PopStateEvent('popstate')) })
  await w.page.waitForURL((u) => u.pathname === '/profile')
  await expect(w.page.getByText('Your details'), `${w.email} waits on Profile`).toBeVisible()
}

const bell = (page: Page) => page.getByRole('button', { name: /^Notifications/ })
/** A pop-up sits over the bell (top right) while it shows: the bell is pressed once the pop-ups have gone, as a person would. */
const openBell = async (page: Page) => {
  // A pop-up stays while the pointer rests on it, so the pointer is taken away first (the last click was on the bell, where they appear).
  await page.mouse.move(400, 600)
  await expect(page.locator('[data-sonner-toast]'), `pop-ups still on ${page.url()}: ${(await page.locator('[data-sonner-toast]').allInnerTexts()).join(' / ')}`).toHaveCount(0, { timeout: 30_000 })
  await bell(page).click()
}
const unread = async (page: Page) => Number(/(\d+) unread/.exec((await bell(page).getAttribute('aria-label')) || '')?.[1] ?? 0)
/** Opens the bell, reads its rows (whole text of each) and closes it again. */
async function bellRows(page: Page): Promise<string[]> {
  await openBell(page)
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  const rows = await menu.getByRole('menuitem').allInnerTexts()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await page.mouse.move(400, 600)
  return rows
}
/** The bell's row that holds `text`, once there is one: the list is asked for again when a notice lands, and the answer takes a moment. */
async function bellRowWith(page: Page, text: string): Promise<string> {
  let row = ''
  await expect
    .poll(
      async () => {
        row = (await bellRows(page)).find((r) => r.includes(text)) ?? ''
        return row !== ''
      },
      { message: `a bell row holds "${text}"`, timeout: 60_000 },
    )
    .toBe(true)
  return row
}
const toastOf = (page: Page, text: string) => page.locator('[data-sonner-toast]').filter({ hasText: text }).first()
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean)
const noticesOf = (w: Who): Notice[] => w.socks.flatMap((s) => s.frames).filter((f) => f.startsWith('42["notification"')).map((f) => JSON.parse(f.slice(2))[1] as Notice)
const heard = (w: Who, text: string) => w.socks.some((s) => s.frames.some((f) => f.includes(text)))
const lastList = (w: Who) => w.lists[w.lists.length - 1]
/**
 * What the login signed in since `from` (the one whose /auth/me was answered after it) asked of the server under /push. A request of the login
 * before it that was still on its way when it signed in (an old page's own check, answered a moment later) is that login's, not theirs.
 */
function pushAskedBy(w: Who, from: number) {
  const later = w.seen.slice(from)
  const me = later.find((x) => x.path === '/auth/me' && x.status === 200)?.as
  expect(me, 'the new login loaded its profile').toBeTruthy()
  return later.filter((x) => x.path.startsWith('/push') && x.as === me)
}

async function signOut(page: Page) {
  // A pop-up sits over the account menu (top right) while it shows, and stays while the pointer rests on it: the pointer is taken away and
  // the pop-ups are let go first, as a person would wait (signOutByKeyboard is for a test that must not wait).
  await page.mouse.move(400, 600)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 30_000 })
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await page.waitForURL((u) => u.pathname.startsWith('/login'))
}

/** The same with the keyboard: a pop-up over the top right corner (where the menu is) is not in the way. */
async function signOutByKeyboard(page: Page) {
  await page.getByRole('button', { name: 'Account menu' }).press('Enter')
  await page.getByRole('menuitem', { name: 'Sign out' }).press('Enter')
  await page.waitForURL((u) => u.pathname.startsWith('/login'))
}

/** Signs in on the sign-in form the page already shows (no reload: whatever the app kept from the login before is still in memory). */
async function signInHere(page: Page, email: string) {
  await expect(page.getByLabel('Email')).toBeVisible()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').and(page.locator('input')).fill(PASSWORD)
  const champions = page.waitForResponse((r) => r.url().includes('/api/v1/champions?period=yesterday') && r.ok(), { timeout: 30_000 }).catch(() => null)
  const me = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/me') && r.ok())
  await page.getByRole('button', { name: /sign in/i }).click()
  const { permissions } = (await (await me).json()).data as { permissions: string[] }
  await page.waitForURL((u) => !u.pathname.startsWith('/login'))
  if (new URL(page.url()).pathname === '/todo' && permissions.includes('champions.view')) {
    const res = await champions
    if (res && !(await res.json()).data.empty) {
      const dialog = page.getByRole('dialog', { name: /champions/i })
      await dialog.getByRole('button', { name: 'Great!' }).click()
      await expect(dialog).toBeHidden()
    }
  }
}

/** Answers every request for the bell's list only after `ms`, so what a page shows in the meantime is what it kept from before. Returns the stop. */
async function holdBellList(page: Page, ms = 3000) {
  const handler = async (route: Route) => {
    if (route.request().method() === 'GET') await pause(ms)
    await route.continue().catch(() => undefined)
  }
  await page.route('**/api/v1/notifications', handler)
  return () => page.unroute('**/api/v1/notifications', handler)
}

/**
 * Ends the page's login the way a long absence or a lost cookie does: the server is never told, every request the page makes is refused
 * (the refresh too), and the page finds out on its next request and shows the sign-in page. Whatever the server holds for that login stays.
 */
async function sessionRunsOut(page: Page) {
  await page.route('**/api/v1/**', (route) => (route.request().url().includes('/auth/login') ? route.continue() : route.fulfill({ status: 401, json: { error: { code: 'UNAUTHORIZED', message: 'Sign in again' } } })))
  // (Profile is a page the login has not opened, so it asks the server at once; a page it opened a moment ago answers from what it holds.)
  await page.evaluate(() => { window.history.pushState(null, '', '/profile'); window.dispatchEvent(new PopStateEvent('popstate')) })
  await page.waitForURL((u) => u.pathname.startsWith('/login'), { timeout: 30_000 })
  await page.unroute('**/api/v1/**')
}

const shots = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : undefined)

test.describe.configure({ mode: 'serial', timeout: 300_000 })
// Playwright's full Chromium (the new headless mode): the default headless shell refuses every notification permission, and the push tests
// need the browser's own notification list (what a login's notices left in the tray at sign-out).
test.use({ channel: 'chromium' })

let admin: Call
const id: Record<string, string> = {}
const people = {} as Record<'sales' | 'sales2' | 'finance' | 'staff' | 'hr' | 'vendor' | 'distributor' | 'dealer', Who>
let service: PushService | undefined
let fcm: Fcm | undefined
let slug = ''

/** A to-do for a login, given by the Super Admin: "New task for you", with `text` as its words. */
async function todoFor(who: string, text: string) {
  const made = await admin('POST', '/tasks', { title: text, date: soon(), assigneeId: id[who] })
  expect(made.status).toBe(201)
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000)
  admin = await apiAs('admin@demo.local')
  const all = (await admin('GET', '/users')).data
  const users = (Array.isArray(all) ? all : all?.items || []) as { id: string; email: string }[]
  for (const key of ['sales', 'finance', 'staff', 'hr', 'tech', 'leader', 'manager']) id[key] = users.find((u) => u.email === `${key}@demo.local`)?.id || ''
  for (const key of ['sales', 'finance', 'staff', 'hr', 'tech', 'leader', 'manager']) expect(id[key], `${key}@demo.local exists`).not.toBe('')
  slug = (await admin('GET', '/auth/me')).data.tenant.slug
  const logins = { sales: 'sales', sales2: 'sales', finance: 'finance', staff: 'staff', hr: 'hr', vendor: 'vendor', distributor: 'distributor', dealer: 'dealer' } as const
  for (const [key, who] of Object.entries(logins)) {
    const w = (people[key as keyof typeof people] = await open(browser, `${who}@demo.local`))
    if (!/^(vendor|distributor|dealer)$/.test(who)) await waitOnProfile(w)
  }
  if (providers()) {
    service = await startPushService()
    fcm = await startFcm()
  }
})

test.afterAll(async () => {
  for (const w of Object.values(people)) await w.ctx.close().catch(() => undefined)
  await service?.close()
  await fcm?.close()
})

// ---------------------------------------------------------------------------------------------------------------------------------------
// 1 and 2: two browsers at once, and the bell's own actions
// ---------------------------------------------------------------------------------------------------------------------------------------

test('two browsers at once: a to-do for one login is told to that login alone, in both directions', async () => {
  const { sales, sales2, finance, staff, vendor } = people
  const a = mark('Alpha')
  await todoFor('sales', a)
  // The login hears it on every browser it is signed in on...
  const shown = await toasted(sales.page, a)
  const shown2 = await toasted(sales2.page, a)
  // ...with the words its bell row carries.
  const [title, body] = lines(shown)
  expect(title).toBe('New task for you')
  expect(body).toBe(a)
  expect(lines(shown2), 'the same words on the other browser').toEqual([title, body])
  const row = await bellRowWith(sales.page, a)
  expect(row).toContain(title)
  expect(row).toContain(body)
  await shots(sales.page, 'sales-told')
  // Nobody else hears it: no pop-up, no live event, no bell row, nothing on the page.
  await quiet()
  for (const w of [finance, staff, vendor]) {
    expect(heard(w, a), `${w.email} was not told`).toBe(false)
    expect(await toastsWith(w.page, a), `${w.email}'s screen showed no pop-up of it`).toEqual([])
    await expect(w.page.getByText(a)).toHaveCount(0)
    expect((await bellRows(w.page)).join('\n')).not.toContain(a)
  }
  // And the other way round: a notice for finance is for finance alone.
  const b = mark('Beta')
  await todoFor('finance', b)
  await toasted(finance.page, b)
  await quiet()
  for (const w of [sales, sales2, staff, vendor]) {
    expect(heard(w, b), `${w.email} was not told`).toBe(false)
    expect(await toastsWith(w.page, b), `${w.email}'s screen showed no pop-up of it`).toEqual([])
    await expect(w.page.getByText(b)).toHaveCount(0)
    expect((await bellRows(w.page)).join('\n')).not.toContain(b)
  }
  await bellRowWith(finance.page, b)
})

test('the bell opens and marks read for the signed-in login alone', async () => {
  const { sales, finance } = people
  const [salesApi, financeApi] = [await apiAs('sales@demo.local'), await apiAs('finance@demo.local')]
  const a = mark('Gamma')
  const b = mark('Delta')
  await todoFor('sales', a)
  await todoFor('finance', b)
  await toasted(sales.page, a)
  await toasted(finance.page, b)
  const count = async (call: Call) => (await call('GET', '/notifications')).data as { unread: number; items: Item[] }
  const before = { sales: await count(salesApi), finance: await count(financeApi) }
  expect(before.sales.unread).toBeGreaterThan(0)
  expect(before.finance.unread).toBeGreaterThan(0)

  // Finance opens its row: it is read for finance, and the page it names opens.
  await openBell(finance.page)
  const marked = finance.page.waitForResponse((r) => /\/notifications\/[a-f0-9]{24}\/read$/.test(r.url()) && r.request().method() === 'POST')
  await finance.page.getByRole('menuitem').filter({ hasText: b }).click()
  expect((await marked).ok()).toBe(true)
  await expect(finance.page).toHaveURL(/\/todo/)
  const afterOpen = { sales: await count(salesApi), finance: await count(financeApi) }
  expect(afterOpen.finance.unread).toBe(before.finance.unread - 1)
  expect(afterOpen.finance.items.find((i) => i.body === b)?.readAt).toBeTruthy()
  // Sales is untouched: the same count, its own row still unread.
  expect(afterOpen.sales.unread).toBe(before.sales.unread)
  expect(afterOpen.sales.items.find((i) => i.body === a)?.readAt).toBeFalsy()

  // Sales marks everything read: that is sales's, not finance's.
  await sales.page.reload()
  await expect(bell(sales.page)).toBeVisible()
  await openBell(sales.page)
  const all = sales.page.waitForResponse((r) => r.url().endsWith('/api/v1/notifications/read') && r.request().method() === 'POST')
  await sales.page.getByRole('menuitem', { name: 'Mark all read' }).click()
  expect((await all).ok()).toBe(true)
  await sales.page.keyboard.press('Escape')
  await expect.poll(() => unread(sales.page)).toBe(0)
  const afterAll = { sales: await count(salesApi), finance: await count(financeApi) }
  expect(afterAll.sales.unread).toBe(0)
  expect(afterAll.finance.unread).toBe(afterOpen.finance.unread)
  // Finance's screen still says so after it loads again.
  await finance.page.reload()
  await expect.poll(() => unread(finance.page)).toBe(afterOpen.finance.unread)
})

test('a notice that arrives while the first bell list is still on its way is in the bell, with its count', async ({ browser }) => {
  const ctx = await newContext(browser)
  const page = await ctx.newPage()
  const w: Who = { email: 'manager@demo.local', ctx, page, socks: [], lists: [], seen: [] }
  watchPage(w, page)
  // The server answers the bell's list at once, but the page receives it late (a slow connection): the list was read before the notice.
  await page.route('**/api/v1/notifications', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const answer = await route.fetch()
    await pause(3500)
    await route.fulfill({ response: answer })
  })
  try {
    await signIn(page, 'manager@demo.local')
    await live(w)
    const note = mark('Slow')
    await todoFor('manager', note)
    await toasted(page, note)
    // The list that was on its way does not hold it; the bell asks again when that one lands, and ends up with the notice.
    await expect.poll(() => lastList(w)?.items.some((i) => i.body === note), { message: 'a list that holds the notice arrived', timeout: 30_000 }).toBe(true)
    await page.unroute('**/api/v1/notifications')
    await bellRowWith(page, note)
    expect(await unread(page)).toBe(lastList(w).unread)
  } finally {
    await ctx.close()
  }
})

// ---------------------------------------------------------------------------------------------------------------------------------------
// 3: one tab, three sign-ins
// ---------------------------------------------------------------------------------------------------------------------------------------

test('one tab, three sign-ins (sales, finance, sales): nothing of the login before is left for the next', async ({ browser }) => {
  const tab = await open(browser, 'sales@demo.local')
  try {
    const { page } = tab
    await expect.poll(() => tab.socks[0]?.userId, 'the first connection is sales').toBe(id.sales)
    const s1 = mark('Sigma')
    await todoFor('sales', s1)
    await toasted(page, s1)
    await expect.poll(() => lastList(tab)?.items.some((i) => i.body === s1), { message: `the bell list was asked for again (${tab.lists.length} lists, ${tab.seen.filter((x) => x.path === '/notifications').length} calls)`, timeout: 20_000 }).toBe(true)
    await bellRowWith(page, s1)
    const salesCount = await unread(page)
    expect(salesCount).toBeGreaterThan(0)

    // Sales signs out from the menu while a pop-up of its is still on the screen: the connection closes and nothing of it stays.
    const s1b = mark('Sigma')
    await todoFor('sales', s1b)
    await expect(toastOf(page, s1b)).toBeVisible({ timeout: 30_000 })
    await signOutByKeyboard(page)
    // (A pop-up that was not dismissed stays its four seconds. One that was is marked as removed while it slides out and leaves the page
    // a moment later, a long moment on a busy machine: what must not be there is a pop-up that is still alive.)
    await pause(300)
    const left = await page.locator('[data-sonner-toast]:not([data-removed="true"])').allInnerTexts()
    expect(left, `no pop-up of sales is left over the sign-in page (${page.url()})`).toEqual([])
    await expect.poll(() => tab.socks[0].closed).toBe(true)
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
    await expect(bell(page)).toHaveCount(0)
    await expect(page.getByText(s1)).toHaveCount(0)

    // While nobody is signed in, one notice for each.
    const s2 = mark('Sigma')
    const f1 = mark('Phi')
    await todoFor('sales', s2)
    await todoFor('finance', f1)

    // Finance signs in on the same page. Its bell list is held back, so what the page shows meanwhile is what it kept from sales.
    const release = await holdBellList(page)
    await signInHere(page, 'finance@demo.local')
    await expect.poll(() => tab.socks[1]?.userId, 'the second connection is finance, with finance\'s own token').toBe(id.finance)
    expect(tab.socks[0].closed, 'sales\'s connection stayed closed').toBe(true)
    expect(await unread(page), 'no count of sales\'s while finance\'s list is on its way').toBe(0)
    const meanwhile = (await bellRows(page)).join('\n')
    for (const text of [s1, s2]) expect(meanwhile).not.toContain(text)
    await expect.poll(() => lastList(tab)?.items.some((i) => i.body === f1), { timeout: 30_000 }).toBe(true)
    await release()
    await bellRowWith(page, f1)
    const financeRows = (await bellRows(page)).join('\n')
    expect(financeRows).toContain(f1)
    for (const text of [s1, s2]) expect(financeRows).not.toContain(text)
    await shots(page, 'tab-finance')

    // A notice for sales while finance is signed in: no pop-up, no live event, no bell row, no count.
    const s3 = mark('Sigma')
    const base = await unread(page)
    await todoFor('sales', s3)
    await quiet(2000)
    expect(await toastsWith(page, s3), 'no pop-up of it, at any time').toEqual([])
    await expect(page.getByText(s3)).toHaveCount(0)
    expect(heard(tab, s3)).toBe(false)
    expect(await unread(page)).toBe(base)
    expect((await bellRows(page)).join('\n')).not.toContain(s3)
    // Finance's own comes through, on this one connection.
    const f2 = mark('Phi')
    await todoFor('finance', f2)
    await toasted(page, f2)
    expect(tab.socks[1].frames.join('')).toContain(f2)
    for (const text of [s1, s2, s3]) expect(tab.socks[1].frames.join(''), 'finance\'s connection never carried sales\'s words').not.toContain(text)

    // Finance signs out, sales signs in again: the same the other way round.
    await signOut(page)
    await expect.poll(() => tab.socks[1].closed).toBe(true)
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
    const release2 = await holdBellList(page)
    await signInHere(page, 'sales@demo.local')
    await expect.poll(() => tab.socks[2]?.userId).toBe(id.sales)
    expect(await unread(page), 'no count of finance\'s while sales\'s list is on its way').toBe(0)
    const meanwhile2 = (await bellRows(page)).join('\n')
    for (const text of [f1, f2]) expect(meanwhile2).not.toContain(text)
    await expect.poll(() => lastList(tab)?.items.some((i) => i.body === s3), { timeout: 30_000 }).toBe(true)
    await release2()
    await bellRowWith(page, s3)
    const salesRows = (await bellRows(page)).join('\n')
    for (const text of [s1, s2, s3]) expect(salesRows).toContain(text)
    for (const text of [f1, f2]) expect(salesRows).not.toContain(text)
    for (const text of [f1, f2]) expect(tab.socks[2].frames.join('')).not.toContain(text)
    expect(tab.socks[0].frames.join('')).not.toContain(f1)
    await shots(page, 'tab-sales-again')
  } finally {
    await tab.ctx.close()
  }
})

// ---------------------------------------------------------------------------------------------------------------------------------------
// 4 and 5: the HR rule on the screens, and links
// ---------------------------------------------------------------------------------------------------------------------------------------

/** Every kind of HR notice an ordinary employee may hear: company news, event invitations, and the answers on their own ticket. */
const EMPLOYEE_HR = /^hrms\.(announcement(\.reminder)?|event\.(invite|update|cancel|reminder)|document\.ready|grievance\.(status|reply|resolved|closed|reopen))$/

test('the HR rule: an employee hears news, invitations and the answers on their own ticket; HR hears the tickets; partners hear none', async () => {
  const { sales, sales2, finance, staff, hr, vendor, distributor, dealer } = people
  const staffApi = await apiAs('staff@demo.local')
  const hrApi = await apiAs('hr@demo.local')
  const typeCount = (w: Who, type: string) => noticesOf(w).filter((n) => n.type === type).length

  // An employee files a complaint: HR's desk is told, no other employee is.
  const before = Object.fromEntries(Object.entries(people).map(([k, w]) => [k, typeCount(w, 'hrms.grievance.new')]))
  const made = await staffApi('POST', '/hrms/my/feedback', { category: 'workplace_complaint', subject: `Pantry tap ${mark('t')}`, description: 'The tap in the pantry leaks and the floor around it is wet every morning.' })
  expect(made.status).toBe(201)
  const ticketId: string = made.data.ticketId
  const ticket: string = made.data.id
  await expect.poll(() => typeCount(hr, 'hrms.grievance.new')).toBe(before.hr + 1)
  const told = noticesOf(hr).filter((n) => n.type === 'hrms.grievance.new').at(-1)!
  expect(told.body).toContain(ticketId)
  expect(await toasted(hr.page, ticketId), "the pop-up is the notice's words").toContain(told.title)
  await bellRowWith(hr.page, ticketId)
  await quiet()
  for (const [k, w] of Object.entries(people)) {
    if (k === 'hr') continue
    expect(typeCount(w, 'hrms.grievance.new'), `${k} was not told of HR's ticket`).toBe(before[k])
    expect((await bellRows(w.page)).join('\n'), `${k}'s bell`).not.toContain(ticketId)
  }

  // HR answers it: the employee who filed it hears, no other login does.
  const beforeReply = Object.fromEntries(Object.entries(people).map(([k, w]) => [k, typeCount(w, 'hrms.grievance.reply')]))
  expect((await hrApi('POST', `/hrms/grievances/${ticket}/reply`, { text: `We will mend the tap ${mark('r')}` })).status).toBe(200)
  await expect.poll(() => typeCount(staff, 'hrms.grievance.reply')).toBe(beforeReply.staff + 1)
  expect(await toasted(staff.page, ticketId), "the pop-up is the notice's words").toContain('There is a reply on your ticket')
  const reply = await bellRowWith(staff.page, ticketId)
  expect(reply, 'the bell holds the answer').toContain('There is a reply on your ticket')
  await quiet()
  for (const [k, w] of Object.entries(people)) {
    if (k === 'staff') continue
    expect(typeCount(w, 'hrms.grievance.reply'), `${k} was not told of staff's answer`).toBe(beforeReply[k])
    // HR's own bell holds the ticket (it was told of it); no other login's does.
    if (k !== 'hr') expect((await bellRows(w.page)).join('\n'), `${k}'s bell`).not.toContain(ticketId)
  }

  // Company news reaches every employee, and no partner.
  const news = mark('News')
  expect((await hrApi('POST', '/hrms/announcements', { title: news, body: 'A plain company news item for everyone on the team.', category: 'company_news', publish: 'now' })).status).toBe(201)
  for (const w of [staff, sales, sales2, finance]) await toasted(w.page, news)
  await quiet()
  for (const w of [vendor, distributor, dealer]) {
    expect(heard(w, news), `${w.email} was not told`).toBe(false)
    expect(await toastsWith(w.page, news), `${w.email}'s screen showed no pop-up of it`).toEqual([])
    await expect(w.page.getByText(news)).toHaveCount(0)
  }

  // What each bell holds of the HR module: an employee's is only what an employee may read; a partner's has none at all.
  for (const w of [staff, sales, finance]) {
    await w.page.reload()
    await expect.poll(() => w.lists.length).toBeGreaterThan(0)
    const hrTypes = lastList(w).items.map((i) => i.type).filter((t) => t.startsWith('hrms.'))
    expect(hrTypes.length, `${w.email} has HR rows`).toBeGreaterThan(0)
    for (const t of hrTypes) expect(t, `${w.email}'s bell holds ${t}`).toMatch(EMPLOYEE_HR)
    for (const n of noticesOf(w).filter((x) => x.type.startsWith('hrms.'))) expect(n.type).toMatch(EMPLOYEE_HR)
  }
  for (const w of [vendor, distributor, dealer]) {
    await w.page.reload()
    await expect.poll(() => w.lists.length).toBeGreaterThan(0)
    expect(lastList(w).items.filter((i) => i.type.startsWith('hrms.')), `${w.email}'s bell`).toEqual([])
  }
  // HR's own bell holds the desk's tickets.
  const hrSocks = hr.socks.length
  await hr.page.reload()
  await expect.poll(() => hr.lists.length).toBeGreaterThan(0)
  // The next test records a resignation at once: HR's page must be listening again (its list comes a moment before its live connection does),
  // or the notice is in the bell but was never heard live, and that test would wait for a frame that had already gone by.
  await expect.poll(() => hr.socks.length, { message: "HR's reloaded page opened its live connection again" }).toBeGreaterThan(hrSocks)
  await live(hr)
  expect(lastList(hr).items.some((i) => i.type === 'hrms.grievance.new' && (i.body || '').includes(ticketId))).toBe(true)
  await shots(staff.page, 'staff-hr-rule')
})

const REFUSED = /You don’t have access to this page|This page is for HR only|Your role does not include this page|Page not found|Could not load this data|Not included in your plan/

/** What the page shows in its main area (the app shell's own bars and bell left out), or the whole body where there is no such area. */
const pageText = async (page: Page) => ((await page.locator('#main-content').count()) ? page.locator('#main-content') : page.locator('body')).innerText()

/** Opens a bell row and reports where it went and whether the page said it was refused. */
async function openRow(page: Page, hasText: string, link: string) {
  await openBell(page)
  const before = await pageText(page)
  await page.getByRole('menuitem').filter({ hasText }).first().click()
  // The address changes as soon as the row is pressed; the page itself follows when its code has loaded (a while later on a busy machine).
  await page.waitForURL((u) => u.pathname === new URL(link, 'http://x').pathname, { timeout: 30_000 }).catch(() => undefined)
  await expect.poll(async () => { const now = (await pageText(page)).trim(); return now !== '' && now !== before.trim() }, { message: 'the page the row names replaced the one before it', timeout: 60_000 }).toBe(true)
  await page.waitForLoadState('networkidle').catch(() => undefined)
  await quiet(800)
  const body = await page.locator('body').innerText()
  const where = { path: new URL(page.url()).pathname, search: new URL(page.url()).search }
  // A post or a ticket opens in a sheet over its page: close it, so the bell can be pressed again.
  await page.keyboard.press('Escape')
  return { ...where, body }
}

test('a resignation is told to HR as a pop-up with its title alone: the person and the case are read in the bell, behind the sign-in', async () => {
  const { hr } = people
  const all = (await admin('GET', '/users')).data
  const leaver = ((Array.isArray(all) ? all : all?.items || []) as { id: string; name: string }[]).find((u) => u.id === id.tech)!
  expect(leaver?.name, 'the employee exists').toBeTruthy()
  const typeCount = (w: Who, type: string) => noticesOf(w).filter((n) => n.type === type).length
  const before = Object.fromEntries(Object.entries(people).map(([k, w]) => [k, typeCount(w, 'hrms.exit.new')]))
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
  // The Super Admin records it (for a letter or a word from the employee): HR is told, and nobody else.
  const made = await admin('POST', '/hrms/exits', { userId: id.tech, resignationDate: day(-2), proposedLastDay: day(28), reasonCategory: 'better_opportunity' })
  expect(made.status).toBe(201)
  try {
    await expect.poll(() => typeCount(hr, 'hrms.exit.new')).toBe(before.hr + 1)
    const told = noticesOf(hr).filter((n) => n.type === 'hrms.exit.new').at(-1)!
    expect(told.body, 'the notice itself carries the case and the person').toContain(leaver.name)
    const caseNo = told.body!.split(':')[0].trim()
    const shown = await toasted(hr.page, told.title)
    expect(shown, 'the pop-up does not name the person: a screen anyone can read').not.toContain(leaver.name)
    expect(shown, 'nor the case').not.toContain(caseNo)
    expect(await bellRowWith(hr.page, caseNo), 'the bell holds the whole text').toContain(leaver.name)
    await quiet()
    for (const [k, w] of Object.entries(people)) {
      if (k === 'hr') continue
      expect(typeCount(w, 'hrms.exit.new'), `${k} was not told of the resignation`).toBe(before[k])
      expect(await toastsWith(w.page, leaver.name), `${k} had no pop-up naming them`).toHaveLength(0)
    }
  } finally {
    // The case is closed again, so the employee is the same for the tests that follow.
    await admin('POST', `/hrms/exits/${made.data.id}/withdraw`, { reason: 'Test over' })
  }
})

test('a bell row opens a page that login may open; a page it may not open says so plainly', async () => {
  const { staff, hr, distributor, vendor } = people
  // The employee's own rows: news and the answer on their ticket.
  const items = lastList(staff).items
  const news = items.find((i) => i.type === 'hrms.announcement')!
  const answer = items.find((i) => i.type === 'hrms.grievance.reply')!
  for (const n of [news, answer]) {
    const opened = await openRow(staff.page, n.title.slice(0, 40), n.link!)
    expect(opened.path, `${n.type} opens its page`).toBe(new URL(n.link!, 'http://x').pathname)
    expect(opened.body, `${n.type}'s page is not a refusal`).not.toMatch(REFUSED)
    expect(opened.body.trim().length, 'the page is not blank').toBeGreaterThan(80)
  }
  // HR's row opens HR's desk.
  const desk = lastList(hr).items.find((i) => i.type === 'hrms.grievance.new')!
  const deskOpened = await openRow(hr.page, desk.body!.slice(0, 20), desk.link!)
  expect(deskOpened.path).toBe(new URL(desk.link!, 'http://x').pathname)
  expect(deskOpened.body).not.toMatch(REFUSED)
  // A link an employee may not open says so, in the words every page uses; it is never blank and shows nothing of HR's.
  await staff.page.goto('/hrms/grievances')
  await expect(staff.page.getByText('This page is for HR only')).toBeVisible()
  await staff.page.goto('/hrms')
  await expect(staff.page.getByText('This page is for HR only')).toBeVisible()
  await expect(staff.page.getByText('GRV-')).toHaveCount(0)
  // A staff-only address in a portal login's browser goes to its own portal, never a page of the company's.
  await distributor.page.goto('/hrms/grievances')
  await expect(distributor.page).toHaveURL(/\/portal/)
  await expect(distributor.page.getByText('GRV-')).toHaveCount(0)
  // A conversation that is not the login's own: the portal says nothing of it (the vendor's talk with the company).
  const vendorApi = await apiAs('vendor@demo.local')
  const note = mark('Private')
  const started = await vendorApi('POST', '/portal/messages', { to: { kind: 'company' }, text: note })
  expect(started.status).toBe(201)
  await distributor.page.goto(`/portal/messages?c=${started.data.id}`)
  // The portal's code loads on demand (on a busy machine that is seconds of a spinner): wait for the page to be there, then give the
  // conversation's request time to answer, and only then look for the words.
  await expect.poll(async () => (await distributor.page.locator('body').innerText()).trim().length, { message: 'not a blank page', timeout: 45_000 }).toBeGreaterThan(60)
  await distributor.page.waitForLoadState('networkidle').catch(() => undefined)
  await quiet(1500)
  await expect(distributor.page.getByText(note)).toHaveCount(0)
  await vendor.page.goto(`/portal/messages?c=${started.data.id}`)
  await expect(vendor.page.getByText(note).first()).toBeVisible()
})

test('a bell row whose record the login can no longer see says so plainly and shows nothing of the record', async () => {
  const { sales } = people
  const name = mark('Stale')
  const made = await admin('POST', '/leads', { firstName: name, assigneeId: id.sales })
  expect(made.status).toBe(201)
  const link = `/leads/${made.data.id}`
  await toasted(sales.page, name)
  // While the lead is sales's, its row opens the lead.
  const open = await openRow(sales.page, name, link)
  expect(open.path).toBe(link)
  await expect(sales.page.locator('#main-content').getByText(name).first(), "the lead's page shows the lead").toBeVisible()
  // The lead changes hands. The row is still in sales's bell; the page it names is not for sales any more, and says so, with nothing of the lead.
  await sales.page.goto('/profile')
  expect((await admin('PATCH', `/leads/${made.data.id}`, { assigneeId: id.leader })).status).toBe(200)
  const stale = await openRow(sales.page, name, link)
  expect(stale.path).toBe(link)
  await expect.poll(() => pageText(sales.page), { message: 'the page says it could not load', timeout: 60_000 }).toContain('Could not load this data')
  const said = await sales.page.locator('body').innerText()
  expect(said, "nothing of the lead is shown to sales").not.toContain(name)
  expect(said.trim().length, 'not a blank page').toBeGreaterThan(80)
  await shots(sales.page, 'stale-record-link')
})

// ---------------------------------------------------------------------------------------------------------------------------------------
// 6: partner portal logins
// ---------------------------------------------------------------------------------------------------------------------------------------

test('partner portal logins have a bell of their own: a portal message reaches one login, a staff notice reaches none', async () => {
  const { sales, finance, staff, vendor, distributor, dealer } = people
  const dealerApi = await apiAs('dealer@demo.local')
  const contacts = (await dealerApi('GET', '/portal/messages/contacts')).data as { kind: string; id: string }[]
  const partner = contacts.find((c) => c.kind === 'partner')!
  const note = mark('Hello')
  expect((await dealerApi('POST', '/portal/messages', { to: { kind: 'partner', id: partner.id }, text: note })).status).toBe(201)
  // The distributor it was written to hears it, with a link into its own portal...
  await toasted(distributor.page, note)
  const told = noticesOf(distributor).find((n) => (n.body || '').includes(note))!
  expect(told.type).toBe('portal.message')
  expect(told.link).toMatch(/^\/portal\/messages/)
  const row = await bellRowWith(distributor.page, note)
  expect(row).toContain(told.title)
  await shots(distributor.page, 'distributor-told')
  // ...and nobody else does: not the sender, not the vendor, not a single staff login.
  await quiet()
  for (const w of [dealer, vendor, sales, finance, staff]) {
    expect(heard(w, note), `${w.email} was not told`).toBe(false)
    await expect(w.page.getByText(note)).toHaveCount(0)
    expect((await bellRows(w.page)).join('\n')).not.toContain(note)
  }
  // The vendor writes to the company: the staff who read vendors' talk (finance) hear it; no portal login does.
  const vendorApi = await apiAs('vendor@demo.local')
  const ask = mark('Invoice')
  expect((await vendorApi('POST', '/portal/messages', { to: { kind: 'company' }, text: ask })).status).toBe(201)
  await toasted(finance.page, ask)
  await quiet()
  for (const w of [distributor, dealer, sales, staff]) {
    expect(heard(w, ask), `${w.email} was not told`).toBe(false)
    expect((await bellRows(w.page)).join('\n')).not.toContain(ask)
  }
  // A portal bell holds portal items only; a staff bell holds none of them.
  for (const w of [vendor, distributor, dealer]) {
    await w.page.reload()
    await expect.poll(() => w.lists.length).toBeGreaterThan(0)
    for (const i of lastList(w).items) expect(i.type, `${w.email}'s bell holds ${i.type}`).toMatch(/^(portal|partner)\./)
    for (const n of noticesOf(w)) expect(n.type).toMatch(/^(portal|partner)\./)
  }
  for (const w of [sales, finance, staff]) {
    await w.page.reload()
    await expect.poll(() => w.lists.length).toBeGreaterThan(0)
    for (const i of lastList(w).items) expect(i.type, `${w.email}'s bell holds ${i.type}`).not.toMatch(/^portal\./)
  }
  // Mark all read in one portal login's bell changes that login's count only.
  const distApi = await apiAs('distributor@demo.local')
  const count = async (call: Call) => ((await call('GET', '/notifications')).data as { unread: number }).unread
  expect(await count(dealerApi)).toBeGreaterThan(0)
  const dealerBefore = await count(dealerApi)
  await distributor.page.reload()
  await openBell(distributor.page)
  const all = distributor.page.waitForResponse((r) => r.url().endsWith('/api/v1/notifications/read') && r.request().method() === 'POST')
  await distributor.page.getByRole('menuitem', { name: 'Mark all read' }).click()
  expect((await all).ok()).toBe(true)
  await distributor.page.keyboard.press('Escape')
  expect(await count(distApi)).toBe(0)
  expect(await count(dealerApi)).toBe(dealerBefore)
})

// ---------------------------------------------------------------------------------------------------------------------------------------
// 7: an end customer's page starts no session behind it
// ---------------------------------------------------------------------------------------------------------------------------------------

test('a customer\'s page opened on a browser a staff login used starts no session and shows none of its notices', async () => {
  const { staff } = people
  const hrApi = await apiAs('hr@demo.local')
  for (const path of [`/my/${slug}`, '/r/service/not-a-real-report']) {
    const page = await staff.ctx.newPage()
    const w: Who = { email: 'customer', ctx: staff.ctx, page, socks: [], lists: [], seen: [] }
    watchPage(w, page)
    try {
      await page.goto(path)
      await page.waitForLoadState('networkidle')
      await quiet(1500)
      // No refresh of the staff session, no profile, no live connection, no bell list, no call with the staff login's token.
      expect(w.seen.filter((s) => s.path.startsWith('/auth/') || s.path === '/notifications'), `${path} asked for a session`).toEqual([])
      expect(w.seen.filter((s) => s.as), `${path} used a login's token`).toEqual([])
      expect(w.socks, `${path} opened a live connection`).toEqual([])
      // A notice for the staff login is a pop-up on the staff login's own page, and on no other.
      // (Company news: an ordinary employee has no To-Do, so a task is not a notice that login may hear.)
      const note = mark('Omega')
      expect((await hrApi('POST', '/hrms/announcements', { title: note, body: 'A plain company news item for everyone on the team.', category: 'company_news', publish: 'now' })).status).toBe(201)
      await toasted(staff.page, note)
      await quiet()
      expect(await toastsWith(page, note), "the customer's page showed no pop-up of the staff login's notice").toEqual([])
      await expect(page.getByText(note)).toHaveCount(0)
      await shots(page, path.startsWith('/my') ? 'customer-page' : 'service-report-page')
    } finally {
      await page.close()
    }
  }
})

// ---------------------------------------------------------------------------------------------------------------------------------------
// 8: sessions that end, a second tab, an expired handshake
// ---------------------------------------------------------------------------------------------------------------------------------------

/** The next Monday to Friday a leave may be asked for, a couple of weeks ahead (a week-off or holiday is refused). */
async function askLeave(call: Call, reason: string) {
  for (let d = 14; d < 45; d++) {
    const day = new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10)
    const r = await call('POST', '/leave', { kind: 'leave', leaveType: 'Casual Leave', from: day, reason })
    if (r.status === 201) return
  }
  throw new Error('No day was open for a leave request')
}

test('a session that ended on the server closes its live connection and leaves nothing of it (pop-up, bell rows, count) for the next login on the page', async ({ browser }) => {
  const approver = await open(browser, 'hr@demo.local')
  try {
    const { page } = approver
    const reason = mark('Trip')
    await askLeave(await apiAs('staff@demo.local'), reason)
    // HR is asked to decide: the pop-up is on its screen and its bell counts the request.
    const popup = page.getByRole('dialog').filter({ hasText: 'New request' })
    await expect(popup).toBeVisible({ timeout: 30_000 })
    await expect(popup).toContainText(reason)
    // (The pop-up is a modal: the bell behind it is out of reach until it is closed, so the list the page loaded is looked at.)
    await expect.poll(() => { const row = lastList(approver)?.items.find((i) => i.body?.includes(reason)); return row ? !row.readAt : undefined }, { message: "HR's bell list holds the request, unread" }).toBe(true)
    expect(lastList(approver).unread, "HR's bell counts it").toBeGreaterThan(0)
    // The server ends HR's session (every request is refused, the refresh too); the page finds out on its next request.
    await page.route('**/api/v1/**', (route) => (route.request().url().includes('/auth/login') ? route.continue() : route.fulfill({ status: 401, json: { error: { code: 'UNAUTHORIZED', message: 'Sign in again' } } })))
    await page.evaluate(() => { window.history.pushState(null, '', '/todo'); window.dispatchEvent(new PopStateEvent('popstate')) })
    await page.waitForURL((u) => u.pathname.startsWith('/login'))
    await expect(popup).toBeHidden()
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
    // The live connection of the login that ended is closed with it (the server still counts it as HR's until it hears that).
    await expect.poll(() => approver.socks[approver.socks.length - 1]?.closed, { message: "HR's live connection is closed once its session has ended" }).toBe(true)
    await page.unroute('**/api/v1/**')
    // Someone else signs in on the same page, without a reload: nothing HR was asked is shown to them. Their bell list is held back, so what
    // the page shows meanwhile is what it kept from HR.
    const release = await holdBellList(page)
    await signInHere(page, 'sales@demo.local')
    await expect(bell(page)).toBeVisible()
    expect(await unread(page), "no count of HR's while sales's list is on its way").toBe(0)
    expect((await bellRows(page)).join('\n'), "no row of HR's while sales's list is on its way").not.toContain(reason)
    await release()
    await quiet(2000)
    await expect(page.getByRole('dialog').filter({ hasText: 'New request' })).toHaveCount(0)
    await expect(page.getByText(reason)).toHaveCount(0)
  } finally {
    await approver.ctx.close()
  }
})

test('a tab never carries on as another login that signed in from a second tab of the same browser', async ({ browser }) => {
  const tab = await open(browser, 'sales@demo.local')
  try {
    const { page } = tab
    await expect.poll(() => tab.socks.length).toBe(1)
    // A second tab of this browser signs in as finance: the browser's one session cookie is finance's now. (The cookie jar is shared by
    // the browser context and its API requests, which is what a second tab's sign-in does to it.)
    const res = await tab.ctx.request.post(new URL('/api/v1/auth/login', page.url()).href, { headers: HEADERS, data: { email: 'finance@demo.local', password: PASSWORD } })
    expect(res.ok()).toBe(true)
    // The first tab's access token is still sales's; it is refused (as it would be when it ran out), the tab asks for a new one and is
    // given finance's. It must not go on showing sales's pages and bell with finance's token.
    await page.route('**/api/v1/push/key', (route) => route.fulfill({ status: 401, json: { error: { code: 'UNAUTHORIZED', message: 'Token expired' } } }), { times: 1 })
    const reloaded = page.waitForEvent('load', { timeout: 30_000 }).then(() => true, () => false)
    const me = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/me') && r.ok(), { timeout: 30_000 }).catch(() => null)
    await openBell(page)
    expect(await reloaded, 'the tab started over (the page loaded again) instead of carrying on as finance with sales\'s screen').toBe(true)
    const signedInAs = (await (await me)?.json())?.data.user.email
    expect(signedInAs, 'the tab starts over as the login the browser holds').toBe('finance@demo.local')
    // Whatever the tab used the new token for after the refusal was a request of the page that started over, not of sales's screen.
    const afterRefresh = tab.seen.slice(tab.seen.findIndex((s) => s.path === '/push/key' && s.status === 401))
    expect(afterRefresh.filter((s) => s.as === id.finance && s.path === '/push/key'), 'the refused request was not repeated as finance').toEqual([])
    await expect(bell(page)).toBeVisible()
  } finally {
    await tab.ctx.close()
  }
})

test('a live connection refused as expired gets a fresh token and connects again', async ({ browser }) => {
  const ctx = await newContext(browser)
  const page = await ctx.newPage()
  const w: Who = { email: 'leader@demo.local', ctx, page, socks: [], lists: [], seen: [] }
  watchPage(w, page)
  let attempts = 0
  // The first attempt meets a server that says the token ran out (what a laptop that slept gets); later ones go to the real server.
  await page.routeWebSocket(/\/socket\.io\//, (ws) => {
    attempts++
    if (attempts > 1) {
      ws.connectToServer()
      return
    }
    ws.send('0{"sid":"e2e-expired","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}')
    ws.onMessage((m) => { if (String(m).startsWith('40')) ws.send('44{"message":"unauthorized"}') })
  })
  try {
    await signIn(page, 'leader@demo.local')
    await expect.poll(() => attempts, { timeout: 30_000 }).toBe(2)
    expect(w.seen.some((s) => s.path === '/auth/refresh' && s.status === 200), 'a fresh token was asked for').toBe(true)
    // The second connection is the login's own and live (accepted by the server): a to-do for it is a pop-up.
    await live(w)
    const note = mark('Reconnect')
    await todoFor('leader', note)
    await toasted(page, note)
  } finally {
    await ctx.close()
  }
})

// ---------------------------------------------------------------------------------------------------------------------------------------
// 9: web push and the Android app
// ---------------------------------------------------------------------------------------------------------------------------------------

const NO_PROVIDERS = 'Start the backend with the variables of e2e/push-provider-env.mjs to run the push tests (see the top of this file)'

/** The subscriptions the page registered, in order, as the server was told: which login, which browser subscription. */
const subscribed = (w: Who) => w.seen.filter((s) => s.method === 'POST' && s.path === '/push/subscribe' && s.status === 201).map((s) => ({ as: s.as, endpoint: new URL(JSON.parse(s.body!).endpoint).pathname }))
const unsubscribed = (w: Who) => w.seen.filter((s) => s.method === 'POST' && s.path === '/push/unsubscribe').map((s) => ({ as: s.as, status: s.status, endpoint: new URL(JSON.parse(s.body!).endpoint).pathname }))
const webHits = (endpoint: string) => service!.hits.filter((h) => h.endpoint === endpoint)
/** The subscription the browser itself holds (its push manager), or null. */
const browserSub = (page: Page) => page.evaluate(async () => (await (await navigator.serviceWorker.ready).pushManager.getSubscription())?.endpoint ?? null)

test('web push: sign-out hands the browser back, sign-in hands it to the next login, a notice never reaches the wrong one', async ({ browser }) => {
  test.skip(!providers(), NO_PROVIDERS)
  const tab = await open(browser, 'sales@demo.local', (ctx) => installBrowserPush(ctx, service!))
  try {
    const { page } = tab
    // Sign-in: this browser is registered for sales, with sales's own token.
    await expect.poll(() => subscribed(tab).length).toBe(1)
    const first = subscribed(tab)[0]
    expect(first.as).toBe(id.sales)
    const a = mark('Push')
    await todoFor('sales', a)
    await expect.poll(() => webHits(first.endpoint).filter((h) => h.body === a).length, { timeout: 30_000 }).toBe(1)
    const hit = webHits(first.endpoint).find((h) => h.body === a)!
    expect(hit).toMatchObject({ title: 'New task for you', tag: 'task.assigned' })
    expect(hit.link).toMatch(/^\/todo/)
    // The notification the browser showed for sales is in the system's list; it goes with sales.
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).showNotification('What sales was told', { tag: 'e2e-last-login' }) })
    expect(await page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).length)).toBe(1)

    // Sign-out: the server is told to forget this browser for sales while the sign-in still works, and the browser drops it.
    await signOut(page)
    const gone = unsubscribed(tab)
    expect(gone).toEqual([{ as: id.sales, status: 204, endpoint: first.endpoint }])
    const order = tab.seen.map((s) => `${s.method} ${s.path}`)
    expect(order.lastIndexOf('POST /push/unsubscribe'), 'the browser is handed back before the session ends').toBeLessThan(order.lastIndexOf('POST /auth/logout'))
    expect(await page.evaluate(async () => (await (await navigator.serviceWorker.ready).pushManager.getSubscription()) === null)).toBe(true)
    expect(await page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).length), 'nothing of sales is left in the notification list').toBe(0)
    // A notice for sales while nobody is signed in goes nowhere.
    const hitsBefore = service!.hits.length
    await todoFor('sales', mark('Nobody'))
    await quiet(2000)
    expect(service!.hits.length).toBe(hitsBefore)

    // Finance signs in on the same page: a new subscription, registered for finance.
    await signInHere(page, 'finance@demo.local')
    await expect.poll(() => subscribed(tab).length).toBe(2)
    const second = subscribed(tab)[1]
    expect(second.as).toBe(id.finance)
    expect(second.endpoint).not.toBe(first.endpoint)
    // A notice for sales does not reach this browser; finance's does.
    const forSales = mark('ForSales')
    const forFinance = mark('ForFinance')
    await todoFor('sales', forSales)
    await todoFor('finance', forFinance)
    await expect.poll(() => webHits(second.endpoint).filter((h) => h.body === forFinance).length, { timeout: 30_000 }).toBe(1)
    await quiet(2000)
    expect(service!.hits.some((h) => h.body === forSales), 'sales\'s notice reached no browser').toBe(false)
    // What the server holds, asked the way the person's own button asks (Profile > "Send a test").
    const salesApi = await apiAs('sales@demo.local')
    const financeApi = await apiAs('finance@demo.local')
    expect((await salesApi('POST', '/push/test')).data.sent, 'sales has no browser now').toBe(0)
    expect((await financeApi('POST', '/push/test')).data.sent, 'finance has this one').toBe(1)

    // And back: sales signs in again and is handed the browser; finance is not.
    await signOut(page)
    expect(unsubscribed(tab).map((u) => u.as)).toEqual([id.sales, id.finance])
    await signInHere(page, 'sales@demo.local')
    await expect.poll(() => subscribed(tab).length).toBe(3)
    expect(subscribed(tab)[2].as).toBe(id.sales)
    expect((await salesApi('POST', '/push/test')).data.sent).toBe(1)
    expect((await financeApi('POST', '/push/test')).data.sent).toBe(0)
  } finally {
    await tab.ctx.close()
  }
})

test('web push: a session the server ended does not leave the browser unregistered for the login that signs in again', async ({ browser }) => {
  test.skip(!providers(), NO_PROVIDERS)
  const tab = await open(browser, 'tech@demo.local', (ctx) => installBrowserPush(ctx, service!))
  try {
    const { page } = tab
    await expect.poll(() => subscribed(tab).length).toBe(1)
    const techApi = await apiAs('tech@demo.local')
    expect((await techApi('POST', '/push/test')).data.sent, 'registered at sign-in').toBe(1)
    // The account is switched off: the server closes its connection and forgets its devices. The page finds out on its next request.
    expect((await admin('PATCH', `/users/${id.tech}`, { status: 'disabled' })).status).toBe(200)
    await expect.poll(() => tab.socks[0].closed, { timeout: 30_000 }).toBe(true)
    await page.evaluate(() => { window.history.pushState(null, '', '/profile'); window.dispatchEvent(new PopStateEvent('popstate')) })
    await page.waitForURL((u) => u.pathname.startsWith('/login'), { timeout: 30_000 })
    expect((await admin('PATCH', `/users/${id.tech}`, { status: 'active' })).status).toBe(200)
    // The same person signs in again on the same page: the browser is registered for them again (it still holds its subscription).
    await signInHere(page, 'tech@demo.local')
    await expect.poll(() => subscribed(tab).length, { timeout: 30_000 }).toBe(2)
    expect(subscribed(tab)[1].as).toBe(id.tech)
    const freshApi = await apiAs('tech@demo.local')
    expect((await freshApi('POST', '/push/test')).data.sent, 'the server holds the browser for them again').toBe(1)
    const note = mark('Again')
    await todoFor('tech', note)
    await expect.poll(() => service!.hits.filter((h) => h.body === note).length, { timeout: 30_000 }).toBe(1)
  } finally {
    await tab.ctx.close()
  }
})

test('web push: what a person turns off stays off for the login after them, and Profile never says "On" for a browser that is not theirs', async ({ browser }) => {
  test.skip(!providers(), NO_PROVIDERS)
  const tab = await open(browser, 'leader@demo.local', (ctx) => installBrowserPush(ctx, service!))
  try {
    const { page } = tab
    await expect.poll(() => subscribed(tab).length).toBe(1)
    await page.goto('/profile')
    await expect(page.getByText('On — you get reminders and alerts even when the app is closed.')).toBeVisible()
    // Leader turns push off on this browser.
    await page.getByRole('button', { name: 'Turn off' }).click()
    await expect(page.getByText('Off on this device.')).toBeVisible()
    expect(unsubscribed(tab).map((u) => u.as)).toEqual([id.leader])
    // The next login on the browser is not given alerts the person before turned off: sign-in registers nothing.
    // (By keyboard: the "turned off" pop-up sits over the account menu, and a pointer resting on a pop-up keeps it there.)
    await signOutByKeyboard(page)
    await signInHere(page, 'manager@demo.local')
    await quiet(2500)
    expect(subscribed(tab).length, 'no registration for the next login').toBe(1)
    const managerApi = await apiAs('manager@demo.local')
    expect((await managerApi('POST', '/push/test')).data.sent).toBe(0)
    // They may turn it on for themselves: then it is theirs.
    await page.goto('/profile')
    await expect(page.getByText('Off on this device.')).toBeVisible()
    await page.getByRole('button', { name: 'Turn on' }).click()
    await expect(page.getByText('On — you get reminders and alerts even when the app is closed.')).toBeVisible()
    expect(subscribed(tab)[1].as).toBe(id.manager)
    expect((await managerApi('POST', '/push/test')).data.sent).toBe(1)
  } finally {
    await tab.ctx.close()
  }

  // A browser that holds a subscription the server does not hold for this login is "Off" in Profile, not "On".
  const late = await open(browser, 'staff@demo.local', async (ctx) => {
    await installBrowserPush(ctx, service!)
    await ctx.route('**/api/v1/push/subscribe', (route) => route.abort())
  })
  try {
    await late.page.goto('/profile')
    await expect(late.page.getByText('Off on this device.')).toBeVisible()
    await expect(late.page.getByRole('button', { name: 'Send a test' })).toHaveCount(0)
    // The browser does not keep a subscription it could not hand to this login: whatever it held would go on serving the login before.
    expect(await browserSub(late.page), 'no subscription is left in the browser').toBeNull()
    await late.ctx.unroute('**/api/v1/push/subscribe')
    await late.page.getByRole('button', { name: 'Turn on' }).click()
    await expect(late.page.getByText('On — you get reminders and alerts even when the app is closed.')).toBeVisible()
    await late.page.getByRole('button', { name: 'Send a test' }).click()
    await toasted(late.page, 'Test notification sent')
  } finally {
    await late.ctx.close()
  }
})

test('web push: a partner login that signs in where a staff login left the browser is not handed it, and the staff login stops hearing there', async ({ browser }) => {
  test.skip(!providers(), NO_PROVIDERS)
  const tab = await open(browser, 'sales@demo.local', (ctx) => installBrowserPush(ctx, service!))
  try {
    const { page } = tab
    await expect.poll(() => subscribed(tab).length).toBe(1)
    const first = subscribed(tab)[0]
    const salesApi = await apiAs('sales@demo.local')
    // Sales's session runs out without a sign-out: the server still holds this browser for sales, and the browser its subscription.
    await sessionRunsOut(page)
    expect(await browserSub(page), "the browser still holds sales's subscription").toContain(first.endpoint)
    // A distributor signs in on the same page. A portal login is not given alerts (the server refuses /push/*), and it is not left the
    // browser of the login before either: the subscription is dropped, so what is sent for sales now finds nobody's screen.
    const seenBefore = tab.seen.length
    await signInHere(page, 'distributor@demo.local')
    await expect(bell(page)).toBeVisible()
    await expect.poll(() => browserSub(page), { message: "the browser let go of sales's subscription" }).toBeNull()
    await openBell(page)
    await page.keyboard.press('Escape')
    // (What the bell asks when it opens is asked at once, and the answer is in the log a moment later: wait before saying nothing was asked.)
    await quiet(2000)
    expect(subscribed(tab).length, 'nothing was registered for the partner').toBe(1)
    expect(unsubscribed(tab), 'the partner asked the server for nothing it would refuse').toEqual([])
    expect(pushAskedBy(tab, seenBefore), 'a portal login asks the server nothing about push, not even from the bell').toEqual([])
    const heardBefore = service!.hits.length
    await todoFor('sales', mark('Stale'))
    await quiet(2500)
    expect(service!.hits.length, 'the push service was handed nothing it could show').toBe(heardBefore)
    expect((await salesApi('POST', '/push/test')).data.sent, 'the server forgot the browser once the push service said it was gone').toBe(0)
  } finally {
    await tab.ctx.close()
  }
})

const registered = (w: Who) => w.seen.filter((s) => s.method === 'POST' && s.path === '/push/native' && s.status === 201).map((s) => ({ as: s.as, token: JSON.parse(s.body!).token as string }))
const unregistered = (w: Who) => w.seen.filter((s) => s.method === 'POST' && s.path === '/push/native/unregister').map((s) => ({ as: s.as, status: s.status, token: JSON.parse(s.body!).token as string }))
const phoneGot = (token: string) => fcm!.messages.filter((m) => m.token === token)

test('Android app: sign-out gives the phone back, sign-in gives it to the next login, a notice never reaches the wrong one', async ({ browser }) => {
  test.skip(!providers(), NO_PROVIDERS)
  const phone: Phone = { calls: [] }
  const tab = await open(browser, 'sales@demo.local', (ctx) => installPhone(ctx, fcm!, phone))
  try {
    const { page } = tab
    await expect.poll(() => registered(tab).length).toBe(1)
    const first = registered(tab)[0]
    expect(first.as).toBe(id.sales)
    const a = mark('Phone')
    await todoFor('sales', a)
    await expect.poll(() => phoneGot(first.token).filter((m) => m.body === a).length, { timeout: 30_000 }).toBe(1)
    expect(phoneGot(first.token).find((m) => m.body === a)).toMatchObject({ title: 'New task for you', tag: 'task.assigned' })

    // Sign-out: the phone is taken off sales (server and Firebase), and what sales was shown leaves the notification shade.
    await signOut(page)
    expect(unregistered(tab)).toEqual([{ as: id.sales, status: 204, token: first.token }])
    const order = tab.seen.map((s) => `${s.method} ${s.path}`)
    expect(order.lastIndexOf('POST /push/native/unregister')).toBeLessThan(order.lastIndexOf('POST /auth/logout'))
    const called = phone.calls.filter((c) => c.plugin === 'PushNotifications').map((c) => c.method)
    expect(called).toContain('unregister')
    expect(called).toContain('removeAllDeliveredNotifications')
    const before = fcm!.messages.length
    await todoFor('sales', mark('Nobody'))
    await quiet(2000)
    expect(fcm!.messages.length, 'nothing is sent to a phone nobody is signed in on').toBe(before)

    // Finance signs in on the phone: its own token, registered for finance; sales's notices do not reach it.
    await signInHere(page, 'finance@demo.local')
    await expect.poll(() => registered(tab).length).toBe(2)
    const second = registered(tab)[1]
    expect(second.as).toBe(id.finance)
    expect(second.token).not.toBe(first.token)
    const forSales = mark('ForSales')
    const forFinance = mark('ForFinance')
    await todoFor('sales', forSales)
    await todoFor('finance', forFinance)
    await expect.poll(() => phoneGot(second.token).filter((m) => m.body === forFinance).length, { timeout: 30_000 }).toBe(1)
    await quiet(2000)
    expect(fcm!.messages.some((m) => m.body === forSales), 'sales\'s notice reached no phone').toBe(false)
    // Its link opens a page finance may open, and one it may not says so plainly.
    await page.evaluate(() => (window as unknown as { __phone: { emit: (e: string, d: unknown) => void } }).__phone.emit('pushNotificationActionPerformed', { actionId: 'tap', notification: { data: { link: '/hrms' } } }))
    await expect(page.getByText('This page is for HR only')).toBeVisible()
    await expect(page.getByText('GRV-')).toHaveCount(0)
  } finally {
    await tab.ctx.close()
  }
})

test('Android app: a sign-out that could not finish does not leave the phone with the login that left, and a "turn off" stays off', async ({ browser }) => {
  test.skip(!providers(), NO_PROVIDERS)
  const phone: Phone = { calls: [] }
  const tab = await open(browser, 'sales@demo.local', (ctx) => installPhone(ctx, fcm!, phone))
  try {
    const { page } = tab
    await expect.poll(() => registered(tab).length).toBe(1)
    const first = registered(tab)[0]
    // The phone is offline for the sign-out request and keeps its Firebase token: the next login is given the SAME token.
    await page.evaluate(() => localStorage.setItem('e2e:phone:keep', '1'))
    await page.route('**/api/v1/push/native/unregister', (route) => route.abort())
    await signOut(page)
    await page.unroute('**/api/v1/push/native/unregister')
    await signInHere(page, 'finance@demo.local')
    await expect.poll(() => registered(tab).length).toBe(2)
    const second = registered(tab)[1]
    expect(second.as).toBe(id.finance)
    expect(second.token, 'the same phone').toBe(first.token)
    const forSales = mark('ForSales')
    const forFinance = mark('ForFinance')
    await todoFor('sales', forSales)
    await todoFor('finance', forFinance)
    await expect.poll(() => phoneGot(first.token).filter((m) => m.body === forFinance).length, { timeout: 30_000 }).toBe(1)
    await quiet(2000)
    expect(phoneGot(first.token).some((m) => m.body === forSales), 'the token moved: sales\'s notice does not reach the phone').toBe(false)

    // Finance turns phone alerts off in Profile; it stays off for the login after them, and after the app starts again.
    await page.goto('/profile')
    await expect(page.getByText('On — you get reminders and alerts even when the app is closed.')).toBeVisible()
    await page.getByRole('button', { name: 'Turn off' }).click()
    await expect(page.getByText('Off on this device.')).toBeVisible()
    await signOut(page)
    await signInHere(page, 'sales@demo.local')
    await quiet(2500)
    expect(registered(tab).length, 'no registration for the login after a turn-off').toBe(2)
    await page.reload()
    await expect(bell(page)).toBeVisible()
    await quiet(2500)
    expect(registered(tab).length, 'nor after the app starts again').toBe(2)
    const note = mark('Quiet')
    await todoFor('sales', note)
    await toasted(page, note)
    await quiet(2000)
    expect(fcm!.messages.some((m) => m.body === note), 'nothing is sent to a phone whose alerts are off').toBe(false)
  } finally {
    await tab.ctx.close()
  }
})

test('Android app: a session the server ended does not leave the phone unregistered for the login that signs in again', async ({ browser }) => {
  test.skip(!providers(), NO_PROVIDERS)
  const phone: Phone = { calls: [] }
  const tab = await open(browser, 'tech@demo.local', (ctx) => installPhone(ctx, fcm!, phone))
  try {
    const { page } = tab
    await expect.poll(() => registered(tab).length).toBe(1)
    const first = registered(tab)[0]
    expect(first.as).toBe(id.tech)
    // The account is switched off: the server closes its connection and forgets the phone. The app finds out on its next request.
    expect((await admin('PATCH', `/users/${id.tech}`, { status: 'disabled' })).status).toBe(200)
    await expect.poll(() => tab.socks[0].closed, { timeout: 30_000 }).toBe(true)
    await page.evaluate(() => { window.history.pushState(null, '', '/profile'); window.dispatchEvent(new PopStateEvent('popstate')) })
    await page.waitForURL((u) => u.pathname.startsWith('/login'), { timeout: 30_000 })
    expect((await admin('PATCH', `/users/${id.tech}`, { status: 'active' })).status).toBe(200)
    // The same person signs in again on the same phone (it still holds its Firebase token): the server is given the phone again.
    await signInHere(page, 'tech@demo.local')
    await expect.poll(() => registered(tab).length, { timeout: 30_000 }).toBe(2)
    expect(registered(tab)[1], 'the same phone, for the same login').toEqual({ as: id.tech, token: first.token })
    const note = mark('PhoneAgain')
    await todoFor('tech', note)
    await expect.poll(() => phoneGot(first.token).filter((m) => m.body === note).length, { timeout: 30_000 }).toBe(1)
  } finally {
    await tab.ctx.close()
  }
})

test('Android app: a partner portal login is not handed the phone, and a tap never opens a page of the company\'s', async ({ browser }) => {
  test.skip(!providers(), NO_PROVIDERS)
  const phone: Phone = { calls: [] }
  const tab = await open(browser, 'distributor@demo.local', (ctx) => installPhone(ctx, fcm!, phone))
  try {
    const { page } = tab
    await expect(bell(page)).toBeVisible()
    await quiet(2500)
    expect(registered(tab), 'a portal login is not registered for phone alerts').toEqual([])
    expect(tab.seen.filter((x) => x.path.startsWith('/push')), 'a portal login asks the server nothing about push').toEqual([])
    // A tap carrying a link into the company's own pages lands in the portal, not on a staff page.
    await page.evaluate(() => (window as unknown as { __phone: { emit: (e: string, d: unknown) => void } }).__phone.emit('pushNotificationActionPerformed', { actionId: 'tap', notification: { data: { link: '/leads' } } }))
    await expect(page).toHaveURL(/\/portal/)
  } finally {
    await tab.ctx.close()
  }
})

test('Android app: a partner login that signs in on a phone a staff login left registered is not handed it, and the staff login stops hearing there', async ({ browser }) => {
  test.skip(!providers(), NO_PROVIDERS)
  const phone: Phone = { calls: [] }
  const tab = await open(browser, 'sales@demo.local', (ctx) => installPhone(ctx, fcm!, phone))
  try {
    const { page } = tab
    await expect.poll(() => registered(tab).length).toBe(1)
    const first = registered(tab)[0]
    expect(first.as).toBe(id.sales)
    const salesApi = await apiAs('sales@demo.local')
    // Sales's session runs out without a sign-out: the server still holds this phone for sales, and Firebase its token.
    await sessionRunsOut(page)
    const asked = () => phone.calls.filter((c) => c.plugin === 'PushNotifications' && c.method === 'unregister').length
    expect(asked(), 'nothing has let go of the token yet').toBe(0)
    // A distributor signs in on the same phone. A portal login is not given phone alerts (the server refuses /push/*), and it is not left
    // the phone of the login before either: the token is dropped, so what is sent for sales now finds no phone.
    const seenBefore = tab.seen.length
    await signInHere(page, 'distributor@demo.local')
    await expect(bell(page)).toBeVisible()
    await expect.poll(asked, { message: "the phone let go of sales's Firebase token" }).toBe(1)
    await openBell(page)
    await page.keyboard.press('Escape')
    // (What the bell asks when it opens is asked at once, and the answer is in the log a moment later: wait before saying nothing was asked.)
    await quiet(2000)
    expect(registered(tab).length, 'nothing was registered for the partner').toBe(1)
    expect(unregistered(tab), 'the partner asked the server for nothing it would refuse').toEqual([])
    expect(pushAskedBy(tab, seenBefore), 'a portal login asks the server nothing about push, not even from the bell').toEqual([])
    const heardBefore = fcm!.messages.length
    await todoFor('sales', mark('Stale'))
    await quiet(2500)
    expect(fcm!.messages.length, 'Firebase was handed nothing it could show').toBe(heardBefore)
    expect(phoneGot(first.token).filter((m) => m.title === 'New task for you'), "nothing of sales's reached the phone").toEqual([])
    expect((await salesApi('POST', '/push/test')).data.sent, 'the server forgot the phone once Firebase said the token was gone').toBe(0)
  } finally {
    await tab.ctx.close()
  }
})

test('Android app: a hand-over the server does not accept leaves the phone with nobody, not with the login that had it', async ({ browser }) => {
  test.skip(!providers(), NO_PROVIDERS)
  const phone: Phone = { calls: [] }
  const tab = await open(browser, 'sales@demo.local', (ctx) => installPhone(ctx, fcm!, phone))
  try {
    const { page } = tab
    await expect.poll(() => registered(tab).length).toBe(1)
    const first = registered(tab)[0]
    const salesApi = await apiAs('sales@demo.local')
    // Sales's session runs out without a sign-out: the server still holds this phone for sales, and Firebase its token.
    await sessionRunsOut(page)
    const asked = () => phone.calls.filter((c) => c.plugin === 'PushNotifications' && c.method === 'unregister').length
    expect(asked(), 'nothing has let go of the token yet').toBe(0)
    // Finance signs in on the same phone, and the server does not take the phone for finance (the request fails): the phone is not left
    // with sales either, or sales's notices would go on arriving on a screen finance is signed in on.
    await page.route('**/api/v1/push/native', (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()))
    await signInHere(page, 'finance@demo.local')
    await expect(bell(page)).toBeVisible()
    await expect.poll(asked, { message: "the phone let go of sales's Firebase token" }).toBe(1)
    await page.unroute('**/api/v1/push/native')
    expect(registered(tab).length, 'nothing was registered for finance').toBe(1)
    const heardBefore = fcm!.messages.length
    await todoFor('sales', mark('Stale'))
    await quiet(2500)
    expect(fcm!.messages.length, 'Firebase was handed nothing it could show').toBe(heardBefore)
    expect(phoneGot(first.token).filter((m) => m.title === 'New task for you'), "nothing of sales's reached the phone").toEqual([])
    expect((await salesApi('POST', '/push/test')).data.sent, 'the server forgot the phone once Firebase said the token was gone').toBe(0)
    // Profile says Off for finance, and turning it on makes the phone finance's.
    await page.goto('/profile')
    await expect(page.getByText('Off on this device.')).toBeVisible()
    await page.getByRole('button', { name: 'Turn on' }).click()
    await expect(page.getByText('On — you get reminders and alerts even when the app is closed.')).toBeVisible()
    expect(registered(tab)[1].as).toBe(id.finance)
    const mine = mark('Mine')
    await todoFor('finance', mine)
    await expect.poll(() => phoneGot(registered(tab)[1].token).filter((m) => m.body === mine).length, { timeout: 30_000 }).toBe(1)
  } finally {
    await tab.ctx.close()
  }
})

// ---------------------------------------------------------------------------------------------------------------------------------------
// The bell as it looks: a staff login and a partner login, on a desktop (light) and a phone (dark)
// ---------------------------------------------------------------------------------------------------------------------------------------

/** Opens the bell once its list has arrived and the menu has finished fading in: a picture of the empty state, or of a half-shown menu, proves nothing. */
async function openBellWithRows(page: Page) {
  await openBell(page)
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem').first(), 'the bell lists its notices').toBeVisible()
  await expect(menu).toHaveCSS('opacity', '1')
  await page.waitForTimeout(300)
  return menu
}

test('the bell opens cleanly for a staff login and a partner login, on a desktop (light) and a phone (dark)', async ({ browser }) => {
  const { staff, distributor } = people
  for (const [w, name] of [[staff, 'staff'], [distributor, 'partner']] as const) {
    await w.page.goto(w.page.url().includes('/portal') ? '/portal' : '/profile')
    await openBellWithRows(w.page)
    await shots(w.page, `bell-${name}-desktop-light`)
    await w.page.keyboard.press('Escape')
  }
  for (const [email, name] of [['staff@demo.local', 'staff'], ['distributor@demo.local', 'partner']] as const) {
    const phone = await open(browser, email, undefined, { viewport: { width: 390, height: 844 }, colorScheme: 'dark', isMobile: true, hasTouch: true })
    try {
      const menu = await openBellWithRows(phone.page)
      const box = await menu.boundingBox()
      expect(box!.x, 'the bell stays on the screen at 390 px').toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(390)
      await shots(phone.page, `bell-${name}-phone-dark`)
    } finally {
      await phone.ctx.close()
    }
  }
})

// ---------------------------------------------------------------------------------------------------------------------------------------
// Browser review: the newer kinds (a vendor's invoice details, a credit request, a partner's bill), a right lost while signed in, the
// bell's own controls on a phone and with the keyboard
// ---------------------------------------------------------------------------------------------------------------------------------------

/**
 * A request to decide (a leave, a discount…) opens a dialog for its approver and stays until it is answered; an earlier test leaves one on
 * HR's screen, and while it is open the page behind it (the bell included) is out of reach, as it is for a person. It is put away with "Later".
 */
async function putAwayRequests(page: Page) {
  const later = page.getByRole('dialog').getByRole('button', { name: 'Later' })
  for (let i = 0; i < 5 && (await later.count()); i++) {
    await later.first().click()
    await expect(later).toHaveCount(0, { timeout: 5_000 }).catch(() => undefined)
  }
}

/** The logins whose screens must not have been told `text` (no live notice, no pop-up, no bell row). */
async function nobodyElseHeard(text: string, others: Who[]) {
  await quiet()
  for (const w of others) {
    await putAwayRequests(w.page)
    expect(heard(w, text), `${w.email} was not told "${text}"`).toBe(false)
    expect(await toastsWith(w.page, text), `${w.email}'s screen showed no pop-up of "${text}"`).toEqual([])
    expect((await bellRows(w.page)).join('\n'), `${w.email}'s bell holds no row of "${text}"`).not.toContain(text)
  }
}

test('a vendor changing its invoice details is told to the logins that edit vendors, live, and to nobody else', async () => {
  const { sales, finance, staff, hr, vendor, distributor, dealer } = people
  const vendorApi = await apiAs('vendor@demo.local')
  const supportApi = await apiAs('support@demo.local') // reads vendors (vendors.view) but may not edit them
  const words = mark('Courts at Nagpur ')
  const before = await unread(finance.page)
  expect((await vendorApi('PATCH', '/portal/vendor/invoice-details', { jurisdiction: words })).status).toBe(200)
  // Finance (vendors.edit) hears it on its open screen: a pop-up, a bell row with the same words, and one more on the count. No reload.
  const shown = await toasted(finance.page, 'changed its invoice details')
  const [title, body] = lines(shown)
  expect(title).toMatch(/changed its invoice details$/)
  expect(body).toMatch(/changed: jurisdiction\.$/)
  const row = await bellRowWith(finance.page, title)
  expect(row).toContain(body)
  await expect.poll(() => unread(finance.page)).toBe(before + 1)
  const told = noticesOf(finance).filter((n) => n.type === 'vendor.profile')
  expect(told).toHaveLength(1)
  expect(told[0].link).toMatch(/^\/billing\?tab=vendors&vendor=[a-f0-9]{24}$/)
  // What the vendor typed is not in the notice (its words are kept in the vendor's own record, read with the right to it).
  expect(JSON.stringify(told)).not.toContain(words.trim())
  await shots(finance.page, 'finance-vendor-profile')
  // Nobody else: not the logins without that right, not the partners, not the vendor itself.
  await nobodyElseHeard('changed its invoice details', [sales, staff, hr, vendor, distributor, dealer])
  // Support reads vendors but does not edit them: nothing is stored for it. The Super Admin, who edits, has it.
  const kinds = async (call: Call) => ((await call('GET', '/notifications')).data as { items: Item[] }).items.filter((i) => i.type === 'vendor.profile').length
  expect(await kinds(supportApi)).toBe(0)
  expect(await kinds(admin)).toBeGreaterThan(0)
  // The row opens the vendor it is about, on a page finance may open.
  await openBell(finance.page)
  await finance.page.getByRole('menuitem').filter({ hasText: title }).first().click()
  await expect(finance.page).toHaveURL((u) => u.pathname === '/billing')
  await expect(finance.page.getByRole('dialog').getByText('Secure Vision Distributors').first()).toBeVisible()
  await finance.page.keyboard.press('Escape')
})

test('a credit request reaches the logins that approve credit, the answer reaches the partner that asked, and neither reaches anyone else', async () => {
  const { sales, finance, staff, hr, vendor, distributor, dealer } = people
  const dealerApi = await apiAs('dealer@demo.local')
  const financeApi = await apiAs('finance@demo.local')
  const why = mark('Season ')
  const ask = await dealerApi('POST', '/portal/finance/credit-requests', { provider: 'company', additional: 1500000, reason: why })
  expect(ask.status).toBe(201)
  const shown = await toasted(finance.page, why)
  expect(lines(shown)[0]).toMatch(/asks for (more )?credit$/)
  const row = await bellRowWith(finance.page, why)
  expect(row).toContain(lines(shown)[0])
  expect(noticesOf(finance).find((n) => (n.body || '').includes(why))?.type).toBe('finance.credit')
  // Not the partners (its own distributor included: it asked the company, not the distributor), not the logins without billing.approve.
  await nobodyElseHeard(why, [sales, staff, hr, vendor, distributor, dealer])
  // The company's answer goes to the dealer that asked.
  expect((await financeApi('POST', `/finance/credit-requests/${ask.data.id ?? ask.data._id}/decide`, { decision: 'approve' })).status).toBe(200)
  const answer = await toasted(dealer.page, 'approved your request for credit')
  expect(lines(answer)[1]).toContain('You can now buy on credit')
  await bellRowWith(dealer.page, 'approved your request for credit')
  expect(noticesOf(dealer).find((n) => n.type === 'portal.credit')?.link).toBe('/portal/credit')
  await nobodyElseHeard('approved your request for credit', [sales, finance, staff, hr, vendor, distributor])
  await shots(dealer.page, 'dealer-credit-approved')
})

test('a partner\'s bill falling due is told to that partner\'s logins that may read money, and to no staff login and no other partner', async () => {
  const { sales, finance, staff, hr, vendor, dealer } = people
  expect((await admin('PUT', '/rules/partner_bill_due', { on: true })).status).toBe(200)
  try {
    const run = await admin('POST', '/rules/partner_bill_due/check')
    expect(run.status).toBe(200)
    // The demo company bills its dealer for a bill that falls due today: the rule finds it and tells the dealer's logins.
    const pay = await toasted(dealer.page, 'Please pay it on or before that day')
    expect(lines(pay)[0]).toMatch(/^(Due today|Due soon|Overdue): /)
    const told = noticesOf(dealer).filter((n) => n.type === 'portal.rule')
    expect(told.length).toBeGreaterThan(0)
    expect(told[0].link).toBe('/portal/money')
    await bellRowWith(dealer.page, lines(pay)[0])
    await nobodyElseHeard('Please pay it on or before that day', [sales, finance, staff, hr, vendor])
  } finally {
    await admin('PUT', '/rules/partner_bill_due', { on: false })
  }
})

test('a login that loses a right while signed in hears no more of it at once, and its old notices of it leave the bell', async () => {
  const { finance } = people
  const vendorApi = await apiAs('vendor@demo.local')
  const financeApi = await apiAs('finance@demo.local')
  const held = (await admin('GET', `/users/${id.finance}/features`)).data.effective as string[]
  const bellNow = async () => (await financeApi('GET', '/notifications')).data as { items: Item[]; unread: number }
  const profileRows = (b: { items: Item[] }) => b.items.filter((i) => i.type === 'vendor.profile').length
  expect(profileRows(await bellNow()), 'finance holds the notice of the first test').toBeGreaterThan(0)
  try {
    // No vendor right left: the open connection is told nothing of a vendor's change, and the notices it already has stop being listed and counted.
    expect((await admin('PUT', `/users/${id.finance}/features`, { permissions: held.filter((p) => !['vendors.view', 'vendors.edit'].includes(p)) })).status).toBe(200)
    const words = mark('Terms ')
    const frames = finance.socks.flatMap((s) => s.frames).length
    expect((await vendorApi('PATCH', '/portal/vendor/invoice-details', { invoiceTerms: words })).status).toBe(200)
    await quiet(2500)
    expect(finance.socks.flatMap((s) => s.frames).slice(frames).some((f) => f.includes('vendor.profile') || f.includes('changed its invoice details')), 'no live notice after the right went').toBe(false)
    const after = await bellNow()
    expect(profileRows(after)).toBe(0)
    await finance.page.reload()
    await expect.poll(() => unread(finance.page)).toBe(after.unread)
    expect((await bellRows(finance.page)).join('\n')).not.toContain('changed its invoice details')
    // The Super Admin still has both.
    expect(((await admin('GET', '/notifications')).data as { items: Item[] }).items.filter((i) => i.type === 'vendor.profile').length).toBeGreaterThan(1)
  } finally {
    expect((await admin('PUT', `/users/${id.finance}/features`, { reset: true })).status).toBe(200)
  }
  // Given back, the old notices are listed again.
  expect(profileRows(await bellNow())).toBeGreaterThan(0)
})

test('a Mango notice whose page the login has lost is not read any more: its amounts and names leave the bell, and return with the page', async () => {
  const { finance } = people
  const financeApi = await apiAs('finance@demo.local')
  const held = (await admin('GET', `/users/${id.finance}/features`)).data.effective as string[]
  const bellNow = async () => (await financeApi('GET', '/notifications')).data as { items: Item[]; unread: number }
  const ruleRows = (b: { items: Item[] }) => b.items.filter((i) => i.type === 'mango.rule' && (i.link || '').startsWith('/billing'))
  for (const key of ['vendor_bill_due', 'invoice_due_soon']) expect((await admin('PUT', `/rules/${key}`, { on: true })).status).toBe(200)
  try {
    for (const key of ['vendor_bill_due', 'invoice_due_soon']) expect((await admin('POST', `/rules/${key}/check`)).status).toBe(200)
    await expect.poll(async () => ruleRows(await bellNow()).length, { message: 'finance is told of the bills and invoices falling due', timeout: 30_000 }).toBeGreaterThan(0)
    const mine = ruleRows(await bellNow())
    const amounts = mine.map((i) => i.body || '').join(' ')
    expect(amounts).toMatch(/₹/)
    // (The list of the reloaded page is waited for: a bell pressed before it arrives is empty, and an empty bell would prove nothing.)
    const listsBefore = finance.lists.length
    await finance.page.reload()
    await expect.poll(() => finance.lists.length).toBeGreaterThan(listsBefore)
    expect((await bellRows(finance.page)).join('\n')).toContain(mine[0].title)
    // Finance loses the billing desk: the rows that lead to it (the bills, the customers' names) are not listed or counted, and the screen agrees.
    expect((await admin('PUT', `/users/${id.finance}/features`, { permissions: held.filter((p) => p !== 'billing.view') })).status).toBe(200)
    const closed = await bellNow()
    expect(ruleRows(closed)).toHaveLength(0)
    expect(JSON.stringify(closed.items)).not.toContain('₹32,790')
    const listsClosed = finance.lists.length
    await finance.page.reload()
    await expect.poll(() => finance.lists.length).toBeGreaterThan(listsClosed)
    expect(lastList(finance).items.length, 'the bell still lists what finance may read').toBeGreaterThan(0)
    await expect.poll(() => unread(finance.page)).toBe(closed.unread)
    const text = (await bellRows(finance.page)).join('\n')
    for (const i of mine) expect(text).not.toContain(i.title)
    await shots(finance.page, 'finance-lost-billing')
  } finally {
    expect((await admin('PUT', `/users/${id.finance}/features`, { reset: true })).status).toBe(200)
    for (const key of ['vendor_bill_due', 'invoice_due_soon']) await admin('PUT', `/rules/${key}`, { on: false })
  }
  expect(ruleRows(await bellNow()).length).toBeGreaterThan(0)
})

test('"Mark all read" is reachable with the keyboard, keeps the panel open, and is a finger-sized target on a phone', async ({ browser }) => {
  const phone = await open(browser, 'sales@demo.local', undefined, { viewport: { width: 390, height: 844 }, colorScheme: 'dark', isMobile: true, hasTouch: true })
  try {
    await todoFor('sales', mark('Kappa'))
    await expect.poll(() => unread(phone.page)).toBeGreaterThan(0)
    await phone.page.mouse.move(200, 600)
    await expect(phone.page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 30_000 })
    // With the keyboard: Enter on the bell opens it and puts the focus inside; the arrow keys reach "Mark all read" (a plain button is skipped by the menu).
    await bell(phone.page).focus()
    await phone.page.keyboard.press('Enter')
    const menu = phone.page.getByRole('menu')
    await expect(menu).toBeVisible()
    await expect(menu).toHaveCSS('opacity', '1')
    const all = menu.getByRole('menuitem', { name: 'Mark all read' })
    await expect(all).toBeVisible()
    // 36 px or more each way: a fingertip can hit it.
    const box = (await all.boundingBox())!
    expect(box.height, 'height of "Mark all read"').toBeGreaterThanOrEqual(36)
    expect(box.width, 'width of "Mark all read"').toBeGreaterThanOrEqual(36)
    await shots(phone.page, 'bell-phone-mark-all')
    // It is the first stop: Enter marks every notice read (for this login) and the panel stays open to show it.
    await expect(all).toBeFocused()
    const marked = phone.page.waitForResponse((r) => r.url().endsWith('/api/v1/notifications/read') && r.request().method() === 'POST')
    await phone.page.keyboard.press('Enter')
    expect((await marked).ok()).toBe(true)
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Mark all read' })).toHaveCount(0)
    await phone.page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(bell(phone.page), 'the focus returns to the bell').toBeFocused()
    await expect.poll(() => unread(phone.page)).toBe(0)
  } finally {
    await phone.ctx.close()
  }
})

test('tapping a notice opens its page at once: a read mark that is slow or never answered does not hold the tap', async ({ browser }) => {
  const w = await open(browser, 'sales@demo.local')
  try {
    const words = mark('Lambda')
    await todoFor('sales', words)
    await toasted(w.page, words)
    // The server's answer to the read mark is held for a long time (a weak connection).
    await w.page.route(/\/api\/v1\/notifications\/[a-f0-9]{24}\/read$/, async (route) => { await pause(20_000); await route.continue().catch(() => undefined) })
    await w.page.mouse.move(400, 600)
    await expect(w.page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 30_000 })
    await w.page.goto('/profile')
    await bellRowWith(w.page, words)
    await openBell(w.page)
    await w.page.getByRole('menuitem').filter({ hasText: words }).click()
    await expect(w.page, 'the page opened without waiting for the read mark').toHaveURL(/\/todo/, { timeout: 5_000 })
    await w.page.unroute(/\/api\/v1\/notifications\/[a-f0-9]{24}\/read$/)
  } finally {
    await w.ctx.close().catch(() => undefined)
  }
})
