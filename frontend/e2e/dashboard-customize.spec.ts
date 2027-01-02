import { test, expect, signIn } from './fixtures'
import type { Browser, BrowserContext, Page } from '@playwright/test'

/**
 * Customize dashboard: the Super Admin hides, orders and resizes the widgets of their own dashboard, saved on the server per person.
 * Every number on screen is compared with the response the page itself loaded, never a typed-in figure. The serial flow changes only
 * the demo Super Admin's own saved arrangement, and ends with it reset. It needs a fresh stack for each run (nothing else may hold a layout).
 * Screenshots are written only when DASHBOARD_SHOTS names a folder.
 */

test.describe.configure({ mode: 'serial', timeout: 150_000 })

// ---------- what the page asks the server ----------
const isLayout = (u: string) => /\/api\/v1\/dashboard\/layout(\?|$)/.test(u)
/** For page.route(): the same test on a URL object (one function, so unroute() can find it). */
const layoutUrl = (u: URL) => isLayout(u.toString())
const isDash = (u: string) => /\/api\/v1\/dashboard(\?|$)/.test(u)
const isDesk = (u: string) => /\/api\/v1\/dashboard\/service-desk(\?|$)/.test(u)
const isCrm = (u: string) => /\/api\/v1\/outreach\/overview(\?|$)/.test(u)

type Tile = { revenue: { collectedToday: number; paymentsToday: number; invoices: number }; leads: { won: number; wonValue: number; lost: number; conversion: number; followUpsToday: number; followUpsOverdue: number } }
type Layout = { layout: null | { version: number; widgets: { id: string; hidden: boolean; span: number }[] }; canCustomize: boolean }

/** A signed-in person in a browser of their own, with everything their page asked for and anything that went wrong. */
type Who = { ctx: BrowserContext; page: Page; email: string; problems: string[]; seen: string[]; allow: Set<number>; token: () => Promise<string> }

async function person(browser: Browser, email: string, phone = false): Promise<Who> {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true } : {})
  // The month-end backup reminder opens a dialog over an admin's page 2.5 s after it loads, in the first days of a month: "Remind me later".
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  // Notification toasts ("Task due") open at the top right, over the bar's buttons, a few seconds after a page loads: they are not what
  // this spec tests, so presses go through them.
  await ctx.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    const s = document.createElement('style')
    s.textContent = '[data-sonner-toaster], [data-sonner-toast] { pointer-events: none !important; }'
    document.head.appendChild(s)
  }))
  if (phone) await ctx.addInitScript(() => { try { localStorage.setItem('ui:theme', JSON.stringify('dark')) } catch { /* private mode */ } })
  const page = await ctx.newPage()
  const problems: string[] = []
  const seen: string[] = []
  const allow = new Set<number>()
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const status = /status of (\d+)/.exec(m.text())?.[1]
    if (status && allow.has(Number(status))) return
    problems.push(`console: ${m.text()}`)
  })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 400 && !allow.has(r.status())) problems.push(`http ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`)
  })
  page.on('request', (r) => { if (r.url().includes('/api/v1/')) seen.push(`${r.method()} ${new URL(r.url()).pathname}${new URL(r.url()).search}`) })
  let bearer = ''
  page.on('request', (r) => { const a = r.headers().authorization; if (a && r.url().includes('/api/v1/')) bearer = a })
  await signIn(page, email)
  return { ctx, page, email, problems, seen, allow, token: async () => bearer }
}

/** Calls the API the way the page does (its own token), for what the test prepares and checks behind the page. */
async function api(w: Who, method: 'GET' | 'PUT' | 'DELETE', path: string, data?: unknown) {
  const r = await w.ctx.request.fetch(`/api/v1${path}`, { method, headers: { authorization: await w.token() }, ...(data !== undefined ? { data } : {}) })
  const body = await r.json().catch(() => ({}))
  return { status: r.status(), data: body.data, error: body.error as { code?: string; message?: string } | undefined }
}

// ---------- the page ----------
const order = (page: Page) => page.locator('[data-widget]').evaluateAll((els) => els.map((e) => e.getAttribute('data-widget') as string))
const live = (page: Page) => page.locator('p[role="status"]')
const customizeButton = (page: Page) => page.getByRole('button', { name: 'Customize dashboard' })
const toolbar = (page: Page) => page.getByRole('region', { name: 'Customize your dashboard' })
const inr = (paise: number) => '₹' + (paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })

/** Waits until the widgets drawn stop changing (figures that came back without a part take its widgets away). */
async function settled(page: Page) {
  // The figures load first: a widget whose figures come back without its part goes once they are there.
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined)
  let last = ''
  let same = 0
  for (let i = 0; i < 50 && same < 5; i++) {
    await page.waitForTimeout(400)
    const now = (await order(page)).join(',')
    same = now && now === last ? same + 1 : 0
    last = now
  }
  expect(same, 'the dashboard settles').toBeGreaterThanOrEqual(5)
  return last.split(',')
}

async function openDashboard(w: Who) {
  const layout = w.page.waitForResponse((r) => isLayout(r.url()) && r.request().method() === 'GET').catch(() => null)
  const dash = w.page.waitForResponse((r) => isDash(r.url()) && r.ok())
  await w.page.goto('/dashboard')
  await expect(w.page.locator('[data-widget="welcome"]')).toBeVisible()
  const ids = await settled(w.page)
  return { ids, dash: (await (await dash).json()).data as Tile, layout: await layout }
}

async function reload(w: Who) {
  const layout = w.page.waitForResponse((r) => isLayout(r.url()) && r.request().method() === 'GET')
  await w.page.reload()
  await expect(w.page.locator('[data-widget="welcome"]')).toBeVisible()
  return { ids: await settled(w.page), layout: (await (await layout).json()).data as Layout }
}

async function customize(page: Page) {
  await customizeButton(page).click()
  await expect(page.getByRole('heading', { name: 'Customizing your dashboard' })).toBeFocused()
}

const putOf = (page: Page) => page.waitForRequest((r) => isLayout(r.url()) && r.method() === 'PUT')

/** How wide a widget is next to its row, as a share of the grid (1 = the whole row). */
async function share(page: Page, id: string) {
  return page.locator(`[data-widget="${id}"]`).evaluate((el) => el.getBoundingClientRect().width / (el.parentElement as HTMLElement).getBoundingClientRect().width)
}

async function noSideways(page: Page) {
  const wide = await page.evaluate(() => {
    const over = [document.documentElement, document.body, document.getElementById('main-content')].filter(Boolean).map((e) => (e as HTMLElement).scrollWidth - (e as HTMLElement).clientWidth)
    const out: string[] = []
    document.querySelectorAll<HTMLElement>('[data-widget]').forEach((e) => { const r = e.getBoundingClientRect(); if (r.right > window.innerWidth + 1 || r.left < -1) out.push(e.dataset.widget ?? '?') })
    return { over: Math.max(...over), out }
  })
  expect(wide.over, 'no sideways scroll').toBeLessThanOrEqual(0)
  expect(wide.out, 'every widget inside the screen').toEqual([])
}

const SHOTS = process.env.DASHBOARD_SHOTS
/** A picture of the whole scrolling page (the page scrolls inside .app-canvas, so the window is made as tall as the page for a moment). */
async function shot(page: Page, name: string, whole = true) {
  if (!SHOTS) return
  const size = page.viewportSize()!
  if (whole) {
    const h = await page.evaluate(() => Math.min(14000, (document.querySelector('.app-canvas') ?? document.documentElement).scrollHeight + 120))
    await page.setViewportSize({ width: size.width, height: Math.max(size.height, h) })
    await page.waitForTimeout(400)
  }
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
  await page.setViewportSize(size)
  await page.waitForTimeout(200)
}

let admin: Who
let standard: string[] = []
let savedOrder: string[] = []
const STATIC_WIDGETS = ['welcome', 'quick-actions', 'plan', 'next-best', 'notifications', 'assignments', 'calendar', 'tasks-today', 'service-desk', 'overview-heading', 'rev-today', 'rev-collected', 'rev-billed', 'rev-outstanding']

test.beforeAll(async ({ browser }) => {
  admin = await person(browser, 'admin@demo.local')
})
test.afterAll(async () => {
  await admin?.ctx.close()
})
test.afterEach(() => {
  expect(admin.problems, admin.problems.join('\n')).toEqual([])
})

test('the standard dashboard has every widget it always had, with the server’s numbers, and nothing is saved yet', async () => {
  const { page } = admin
  const { ids, dash, layout } = await openDashboard(admin)
  standard = ids

  // The layout is asked for by the Super Admin, and there is none yet.
  expect(layout, 'the layout was asked for').not.toBeNull()
  expect((await layout!.json()).data).toEqual({ layout: null, canCustomize: true })
  await expect(customizeButton(page)).toBeVisible()
  await expect(page.locator('[data-handle]')).toHaveCount(0)

  // The widgets of the day, in the order the dashboard has always had them.
  expect(standard.filter((id) => STATIC_WIDGETS.includes(id))).toEqual(STATIC_WIDGETS)
  expect(new Set(standard).size, 'each widget once').toBe(standard.length)

  // The figures are the server's.
  await expect(page.locator('[data-widget="rev-today"]')).toContainText(inr(dash.revenue.collectedToday))
  await expect(page.locator('[data-widget="rev-today"]')).toContainText(`${dash.revenue.paymentsToday} payment(s)`)
  await expect(page.locator('[data-widget="rev-billed"]')).toContainText(`${dash.revenue.invoices} invoice(s)`)
  await expect(page.locator('[data-widget="lead-won"]')).toContainText(inr(dash.leads.wonValue))
  await expect(page.locator('[data-widget="lead-lost"]')).toContainText(`${dash.leads.conversion}% win rate`)
  await expect(page.locator('[data-widget="lead-followups"]')).toContainText(`${dash.leads.followUpsOverdue} overdue`)
  await expect(page.locator('[data-widget="ring-win"]')).toContainText(`${dash.leads.won} won, ${dash.leads.lost} lost`)
  // Today's plan and the next best action are two widgets, and the welcome banner keeps its two buttons.
  await expect(page.locator('[data-widget="plan"]')).toBeVisible()
  await expect(page.locator('[data-widget="next-best"]')).toBeVisible()
  await expect(page.locator('[data-widget="welcome"]').getByRole('button', { name: /Start my day/ })).toBeVisible()
  await expect(page.locator('[data-widget="welcome"]').getByRole('button', { name: 'Ask Mango', exact: true })).toBeVisible()
  // Side by side on a wide screen, as always: Today's plan on the left, the next best action on the right, in the same row.
  const plan = (await page.locator('[data-widget="plan"]').boundingBox())!
  const next = (await page.locator('[data-widget="next-best"]').boundingBox())!
  expect(plan.x).toBeLessThan(next.x)
  expect(Math.abs(plan.y - next.y)).toBeLessThan(4)
  // The service desk asked for its own figures.
  expect(admin.seen.some((s) => isDesk(s)), 'the service desk asked for its figures').toBe(true)
  await shot(page, 'admin-1440-standard')
})

test('Customize frames every widget; hiding one and saving keeps it out of the page and its figures unasked for', async () => {
  const { page } = admin
  await customize(page)
  // Every widget has a frame, a handle, Move earlier/later, a width and Hide; nothing is changed yet.
  await expect.poll(() => page.locator('[role="group"][data-widget]').evaluateAll((els) => els.map((e) => e.getAttribute('data-widget')).sort()), { message: 'a frame for every widget of the standard dashboard' }).toEqual([...standard].sort())
  await expect(page.locator('[data-handle]')).toHaveCount(standard.length)
  await expect(page.locator('[data-hide]')).toHaveCount(standard.length)
  await expect(toolbar(page).getByText('No changes yet.')).toBeVisible()
  await expect(toolbar(page).getByRole('button', { name: 'Save' })).toBeDisabled()
  await expect(toolbar(page).getByRole('button', { name: /Hidden widgets \(0\)/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Move Welcome banner earlier' })).toBeDisabled()
  await shot(page, 'admin-1440-customize')

  // Hide the service desk: it goes, focus moves to a neighbour's handle, and the list of hidden widgets grows.
  await page.getByRole('button', { name: 'Hide Service desk' }).click()
  await expect(page.locator('[data-widget="service-desk"]')).toHaveCount(0)
  await expect(page.locator('[data-handle="overview-heading"]')).toBeFocused()
  await expect(live(page)).toContainText('Service desk is hidden')
  await expect(toolbar(page).getByText('You have changes that are not saved.')).toBeVisible()
  await expect(toolbar(page).getByRole('button', { name: /Hidden widgets \(1\)/ })).toBeVisible()

  const put = putOf(page)
  await toolbar(page).getByRole('button', { name: 'Save' }).click()
  const sent = (await put).postDataJSON() as { widgets: { id: string; hidden: boolean; span: number }[] }
  expect(Object.keys(sent)).toEqual(['widgets'])
  for (const w of sent.widgets) expect(Object.keys(w).sort(), 'only id, hidden and span are sent').toEqual(['hidden', 'id', 'span'])
  expect(sent.widgets.map((w) => w.id).sort(), 'every widget, hidden ones too').toEqual([...standard].sort())
  expect(sent.widgets.find((w) => w.id === 'service-desk')).toMatchObject({ hidden: true })
  expect(sent.widgets.filter((w) => !w.hidden).map((w) => w.id)).toEqual(standard.filter((id) => id !== 'service-desk'))

  // Saved only once the server said yes: the page is back in view mode, says so, and Customize has focus.
  await expect(page.getByText('Dashboard arrangement saved')).toBeVisible()
  await expect(toolbar(page)).toHaveCount(0)
  await expect(customizeButton(page)).toBeFocused()
  await expect(page.getByRole('region', { name: 'Service desk' })).toHaveCount(0)

  // After a reload the service desk stays away, and its data is not fetched.
  const mark = admin.seen.length
  const { ids, layout } = await reload(admin)
  expect(ids).toEqual(standard.filter((id) => id !== 'service-desk'))
  expect(layout.layout?.widgets.find((w) => w.id === 'service-desk')).toMatchObject({ hidden: true, span: 12 })
  expect(admin.seen.slice(mark).filter(isDesk), 'no request for a hidden widget’s figures').toEqual([])
  expect(admin.seen.slice(mark).some((s) => isDash(s)), 'the figures the visible widgets share are still asked for').toBe(true)
})

test('the hidden list shows what each hidden widget is, Show brings it back, and Cancel asks before throwing changes away', async () => {
  const { page } = admin
  await customize(page)
  await toolbar(page).getByRole('button', { name: /Hidden widgets \(1\)/ }).click()
  const tray = page.getByRole('dialog', { name: 'Hidden widgets' })
  await expect(tray.getByText('Service desk', { exact: true })).toBeVisible()
  await expect(tray.getByText(/Live tickets, money and crew/)).toBeVisible()
  await shot(page, 'admin-1440-hidden-tray', false)
  await tray.getByRole('button', { name: 'Show Service desk' }).click()
  // The last hidden one: the list closes and focus goes to the widget that came back, in its old place.
  await expect(tray).toHaveCount(0)
  await expect(page.locator('[data-handle="service-desk"]')).toBeFocused()
  expect(await order(page)).toEqual(standard)
  await expect(toolbar(page).getByRole('button', { name: /Hidden widgets \(0\)/ })).toBeVisible()

  // Cancel asks; "Cancel" in the question stays; discarding goes back to what was saved.
  await toolbar(page).getByRole('button', { name: 'Cancel' }).click()
  const ask = page.getByRole('dialog', { name: 'Discard your changes?' })
  await expect(ask).toBeVisible()
  await shot(page, 'admin-1440-discard-question', false)
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  await expect(toolbar(page)).toBeVisible()
  expect(await order(page)).toEqual(standard)
  await toolbar(page).getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('dialog', { name: 'Discard your changes?' }).getByRole('button', { name: 'Discard changes' }).click()
  await expect(toolbar(page)).toHaveCount(0)
  await expect(customizeButton(page)).toBeFocused()
  expect(await order(page)).toEqual(standard.filter((id) => id !== 'service-desk'))

  // With nothing changed, Cancel does not ask.
  await customize(page)
  await toolbar(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(toolbar(page)).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('widgets move with the buttons, with the keyboard and with the mouse, and a width is chosen; Save keeps it all after a reload', async () => {
  const { page } = admin
  await customize(page)
  const start = await order(page)

  // Buttons: Notifications one place later, announced, and the button that was pressed keeps focus.
  await page.getByRole('button', { name: 'Move Notifications later' }).click()
  let now = await order(page)
  expect(now.indexOf('notifications')).toBe(start.indexOf('notifications') + 1)
  expect(now.indexOf('assignments')).toBe(start.indexOf('assignments') - 1)
  await expect(live(page)).toContainText('Moved Notifications to position')
  await expect(page.locator('[data-move="later:notifications"]')).toBeFocused()

  // Keyboard: Space picks the handle up, an arrow moves it, Space drops it, and each step is spoken.
  const beforeKey = now
  await page.locator('[data-handle="assignments"]').focus()
  await page.keyboard.press('Space')
  await expect(page.locator('[id^="DndLiveRegion"]')).toContainText('Picked up Assignments')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('[id^="DndLiveRegion"]')).toContainText('Assignments is over position')
  await page.keyboard.press('Space')
  await expect(page.locator('[id^="DndLiveRegion"]')).toContainText(/Moved Assignments|dropped/)
  now = await order(page)
  expect(now.indexOf('assignments'), 'Assignments moved one place to the right').toBe(beforeKey.indexOf('assignments') + 1)
  await expect(page.locator('[data-handle="assignments"]')).toBeFocused()

  // Mouse: drag the Week calendar's handle onto Notifications, which is earlier in the same row.
  const beforeDrag = now
  await page.evaluate(() => document.querySelector('[data-handle="calendar"]')?.scrollIntoView({ block: 'center' }))
  const handle = (await page.locator('[data-handle="calendar"]').boundingBox())!
  const target = (await page.locator('[data-widget="notifications"]').boundingBox())!
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  await page.mouse.down()
  await page.mouse.move(handle.x + handle.width / 2 + 12, handle.y + handle.height / 2 + 12, { steps: 4 })
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 25 })
  await page.mouse.up()
  now = await order(page)
  expect(now.indexOf('calendar'), 'the calendar moved earlier').toBeLessThan(beforeDrag.indexOf('calendar'))
  expect(now.length).toBe(beforeDrag.length)

  // Width: Notifications to Half, which is half of the row.
  await page.evaluate(() => document.querySelector('[data-handle="notifications"]')?.scrollIntoView({ block: 'center' }))
  await page.getByLabel('Width of Notifications').selectOption({ label: 'Half' })
  await expect(live(page)).toContainText('Notifications is now half')
  expect(Math.abs((await share(page, 'notifications')) - 0.5)).toBeLessThan(0.03)
  await shot(page, 'admin-1440-customize-changed')

  const wanted = await order(page)
  const put = putOf(page)
  await toolbar(page).getByRole('button', { name: 'Save' }).click()
  const sent = (await put).postDataJSON() as { widgets: { id: string; hidden: boolean; span: number }[] }
  expect(sent.widgets.find((w) => w.id === 'notifications')).toMatchObject({ hidden: false, span: 6 })
  expect(sent.widgets.filter((w) => !w.hidden).map((w) => w.id), 'the order saved is the order on the page').toEqual(wanted)
  await expect(toolbar(page)).toHaveCount(0)

  // The same after a reload.
  const { ids, layout } = await reload(admin)
  expect(ids).toEqual(wanted)
  expect(layout.layout?.widgets.filter((w) => !w.hidden).map((w) => w.id)).toEqual(wanted)
  expect(Math.abs((await share(page, 'notifications')) - 0.5)).toBeLessThan(0.03)
  savedOrder = wanted
  await shot(page, 'admin-1440-saved')
})

test('the arrangement follows the person: another browser signed in as the same Super Admin sees it', async ({ browser }) => {
  const other = await person(browser, 'admin@demo.local')
  try {
    const { ids, layout } = await openDashboard(other)
    expect((await layout!.json()).data.layout.widgets.length).toBeGreaterThan(0)
    expect(ids).toEqual(savedOrder)
    expect(Math.abs((await share(other.page, 'notifications')) - 0.5)).toBeLessThan(0.03)
    expect(other.problems).toEqual([])
  } finally {
    await other.ctx.close()
  }
})

test('a saved arrangement that names a widget this version does not have is ignored there, and new widgets come last at their standard width', async () => {
  const { page } = admin
  // Behind the page: one widget first at full width, one that does not exist, and one this person may not have (finance only).
  const saved = await api(admin, 'PUT', '/dashboard/layout', {
    widgets: [
      { id: 'ring-win', hidden: false, span: 12 },
      { id: 'no-such-widget', hidden: false, span: 6 },
      { id: 'money-cash', hidden: true, span: 6 },
    ],
  })
  expect(saved.status).toBe(200)
  const { ids } = await reload(admin)
  // Win rate is first and full width; every other widget follows in the standard order; the unknown one is nowhere.
  expect(ids[0]).toBe('ring-win')
  expect(ids.slice(1)).toEqual(standard.filter((id) => id !== 'ring-win'))
  expect(await share(page, 'ring-win')).toBeGreaterThan(0.97)
  expect(ids).not.toContain('no-such-widget')
  expect(ids).not.toContain('money-cash')

  // Saving again drops the unknown id, keeps what was saved for the widget that is not available now, and lists every widget drawn.
  await customize(page)
  await page.getByRole('button', { name: 'Hide Quick actions' }).click()
  const put = putOf(page)
  await toolbar(page).getByRole('button', { name: 'Save' }).click()
  const sent = (await put).postDataJSON() as { widgets: { id: string; hidden: boolean; span: number }[] }
  const byId = Object.fromEntries(sent.widgets.map((w) => [w.id, w]))
  expect(byId['no-such-widget']).toBeUndefined()
  expect(byId['money-cash']).toEqual({ id: 'money-cash', hidden: true, span: 6 })
  expect(byId['quick-actions']).toMatchObject({ hidden: true })
  expect(sent.widgets.map((w) => w.id).filter((id) => id !== 'money-cash').sort()).toEqual([...standard].sort())
  await expect(toolbar(page)).toHaveCount(0)
})

test('a save that fails keeps the arrangement and says why; a refused save says so and leaves Customize', async () => {
  const { page } = admin
  await customize(page)
  await page.getByRole('button', { name: 'Hide Suggestion card' }).or(page.getByRole('button', { name: 'Hide Week calendar' })).first().click()
  const before = await order(page)

  // 500: the arrangement stays, the server's own message is shown, nothing says "saved".
  admin.allow.add(500)
  await page.route(layoutUrl, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'The layout could not be stored just now.' } }) })
  })
  await toolbar(page).getByRole('button', { name: 'Save' }).click()
  await expect(toolbar(page).getByRole('alert')).toHaveText('Not saved. The layout could not be stored just now.')
  await expect(page.getByText('Dashboard arrangement saved')).toHaveCount(0)
  await expect(toolbar(page)).toBeVisible()
  expect(await order(page)).toEqual(before)
  await expect(toolbar(page).getByRole('button', { name: 'Save' })).toBeEnabled()
  await shot(page, 'admin-1440-save-failed', false)
  await page.unroute(layoutUrl)
  admin.allow.delete(500)

  // 403: the page says so, leaves Customize, and shows the dashboard as it was saved.
  admin.allow.add(403)
  await page.route(layoutUrl, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Only the Super Admin can customize the dashboard' } }) })
  })
  await toolbar(page).getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Only the Super Admin can customize the dashboard' })).toBeVisible()
  await expect(toolbar(page)).toHaveCount(0)
  await shot(page, 'admin-1440-save-refused', false)
  await page.unroute(layoutUrl)
  admin.allow.delete(403)
  expect(await order(page), 'the saved arrangement is shown again').not.toEqual(before)
})

test('pressing Save twice fast sends one request', async () => {
  const { page } = admin
  await reload(admin)
  await customize(page)
  await page.getByRole('button', { name: 'Hide Win rate' }).click()
  let puts = 0
  await page.route(layoutUrl, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    puts++
    await new Promise((r) => setTimeout(r, 700))
    await route.fallback()
  })
  const save = toolbar(page).getByRole('button', { name: 'Save' })
  await save.dblclick()
  await expect(toolbar(page)).toHaveCount(0)
  await page.waitForTimeout(500)
  expect(puts, 'one request for two presses').toBe(1)
  await page.unroute(layoutUrl)
})

test('leaving with changes that are not saved asks first, in the app and on closing the tab', async () => {
  const { page } = admin
  await customize(page)
  // Nothing changed: the tab may close without a question, and a link opens its page.
  const quiet = await page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented })
  expect(quiet, 'no question while nothing is changed').toBe(false)
  await page.getByRole('button', { name: 'Hide Notifications' }).click()
  const asked = await page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented })
  expect(asked, 'the browser is asked to confirm closing the tab').toBe(true)

  await page.getByRole('link', { name: 'Leads', exact: true }).first().click()
  const ask = page.getByRole('dialog', { name: 'Leave without saving?' })
  await expect(ask).toBeVisible()
  await shot(page, 'admin-1440-leave-question', false)
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  await expect(page).toHaveURL(/\/dashboard$/)
  await expect(toolbar(page)).toBeVisible()
  await expect(toolbar(page).getByText('You have changes that are not saved.')).toBeVisible()

  await page.getByRole('link', { name: 'Leads', exact: true }).first().click()
  await page.getByRole('dialog', { name: 'Leave without saving?' }).getByRole('button', { name: 'Leave without saving' }).click()
  await expect(page).toHaveURL(/\/leads/)
  // Back on the dashboard the unsaved change is gone and Customize is a button again.
  await openDashboard(admin)
  await expect(customizeButton(page)).toBeVisible()
  expect(await order(page)).toContain('notifications')
})

test('Reset to default asks, then removes the saved arrangement and the standard dashboard is back', async () => {
  const { page } = admin
  await customize(page)
  await toolbar(page).getByRole('button', { name: 'Reset to default' }).click()
  const ask = page.getByRole('dialog', { name: 'Reset to the standard layout?' })
  await expect(ask).toBeVisible()
  await shot(page, 'admin-1440-reset-question', false)
  // "Cancel" leaves everything as it was, and nothing is deleted.
  const mark = admin.seen.length
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  expect(admin.seen.slice(mark).filter((s) => s.startsWith('DELETE'))).toEqual([])

  await toolbar(page).getByRole('button', { name: 'Reset to default' }).click()
  const gone = page.waitForRequest((r) => isLayout(r.url()) && r.method() === 'DELETE')
  await page.getByRole('dialog', { name: 'Reset to the standard layout?' }).getByRole('button', { name: 'Reset to default' }).click()
  await gone
  await expect(page.getByText('Dashboard reset to the standard layout')).toBeVisible()
  await expect(toolbar(page)).toHaveCount(0)
  await expect(customizeButton(page)).toBeFocused()
  expect(await settled(page)).toEqual(standard)

  // The server holds nothing any more, and a reload shows the standard dashboard.
  const held = await api(admin, 'GET', '/dashboard/layout')
  expect(held.data).toEqual({ layout: null, canCustomize: true })
  expect((await reload(admin)).ids).toEqual(standard)
  // With nothing saved and nothing changed there is nothing to reset.
  await customize(page)
  await expect(toolbar(page).getByRole('button', { name: 'Reset to default' })).toBeDisabled()
  await toolbar(page).getByRole('button', { name: 'Cancel' }).click()
})

test('hiding every widget that shows a figure set stops that figure set being asked for', async () => {
  const { page } = admin
  // The customer CRM figures are shared by a heading and five tiles; hide them all and the page stops asking for them.
  expect(admin.seen.some(isCrm), 'the standard dashboard asks for the CRM figures').toBe(true)
  await customize(page)
  for (const name of ['Customer CRM heading', 'Customers', 'Campaigns', 'Messages sent', 'Replies', 'Follow-ups due']) {
    await page.getByRole('button', { name: `Hide ${name}`, exact: true }).click()
  }
  await toolbar(page).getByRole('button', { name: 'Save' }).click()
  await expect(toolbar(page)).toHaveCount(0)
  const mark = admin.seen.length
  await reload(admin)
  expect(admin.seen.slice(mark).filter(isCrm), 'no request for the figures of hidden widgets').toEqual([])
  expect(admin.seen.slice(mark).some(isDash)).toBe(true)
  // Put the standard dashboard back for whoever runs next.
  await api(admin, 'DELETE', '/dashboard/layout')
})

test('a layout that cannot be read says so and offers Try again, and a dashboard with everything hidden says how to get it back', async () => {
  const { page } = admin
  // The saved arrangement cannot be read: the standard dashboard is shown, with the reason and a way to try again.
  admin.allow.add(500)
  await page.route(layoutUrl, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'The saved layout could not be read just now.' } }) })
  })
  await page.reload()
  const alert = page.getByRole('alert').filter({ hasText: 'Your saved arrangement could not be loaded' })
  await expect(alert).toBeVisible()
  await expect(alert).toContainText('The saved layout could not be read just now.')
  await expect(page.locator('[data-widget="welcome"]')).toBeVisible()
  await expect(customizeButton(page)).toHaveCount(0)
  await shot(page, 'admin-1440-layout-failed', false)
  await page.unroute(layoutUrl)
  admin.allow.delete(500)
  await alert.getByRole('button', { name: 'Try again' }).click()
  await expect(alert).toHaveCount(0)
  await expect(customizeButton(page)).toBeVisible()

  // Everything hidden: nothing is drawn but a message that says how to get it back, and Hidden widgets lists every one.
  const saved = await api(admin, 'PUT', '/dashboard/layout', { widgets: standard.map((id) => ({ id, hidden: true, span: 12 })) })
  expect(saved.status).toBe(200)
  await page.reload()
  await expect(page.getByText('Everything on your dashboard is hidden')).toBeVisible()
  await expect(page.locator('[data-widget]')).toHaveCount(0)
  await shot(page, 'admin-1440-all-hidden', false)
  await customize(page)
  await expect(toolbar(page).getByRole('button', { name: `Hidden widgets (${standard.length})` })).toBeVisible()
  await toolbar(page).getByRole('button', { name: /Hidden widgets/ }).click()
  await page.getByRole('dialog', { name: 'Hidden widgets' }).getByRole('button', { name: 'Show Welcome banner' }).click()
  await expect(page.locator('[data-widget="welcome"]')).toBeVisible()
  await page.getByRole('dialog', { name: 'Hidden widgets' }).getByRole('button', { name: 'Done' }).click()
  await toolbar(page).getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('dialog', { name: 'Discard your changes?' }).getByRole('button', { name: 'Discard changes' }).click()
  await api(admin, 'DELETE', '/dashboard/layout')
})

test('on a phone, in the dark, Customize works with buttons alone, nothing runs off the screen and every control is big enough to tap', async ({ browser }) => {
  const phone = await person(browser, 'admin@demo.local', true)
  const { page } = phone
  try {
    const { ids } = await openDashboard(phone)
    expect(ids).toEqual(standard)
    await noSideways(page)
    // Stacked on a phone the standard arrangement keeps the next best action above today's plan, as it always did.
    const top = async (id: string) => (await page.locator(`[data-widget="${id}"]`).boundingBox())!.y
    expect(await top('next-best')).toBeLessThan(await top('plan'))
    expect(await top('quick-actions')).toBeLessThan(await top('next-best'))
    await shot(page, 'phone-390-dark-standard')

    await customize(page)
    await noSideways(page)
    await shot(page, 'phone-390-dark-customize')

    // Every control of the bar and of the first frames is at least 36 px either way.
    const small = await page.evaluate(() => {
      const out: string[] = []
      const sel = 'section[aria-label="Customize your dashboard"] button, [data-handle], [data-move], [data-hide], select[aria-label^="Width of"]'
      document.querySelectorAll<HTMLElement>(sel).forEach((e) => {
        const r = e.getBoundingClientRect()
        if (r.width < 35.5 || r.height < 35.5) out.push(`${e.getAttribute('aria-label') || e.textContent?.trim()} ${Math.round(r.width)}x${Math.round(r.height)}`)
      })
      return out
    })
    expect(small, 'tap targets of at least 36 px').toEqual([])

    // Buttons only: hide the service desk, move Notifications later, save.
    await page.getByRole('button', { name: 'Hide Service desk' }).click()
    await page.getByRole('button', { name: 'Move Notifications later' }).click()
    const wanted = await order(page)
    await noSideways(page)
    await toolbar(page).getByRole('button', { name: /Hidden widgets \(1\)/ }).click()
    const tray = page.getByRole('dialog', { name: 'Hidden widgets' })
    await expect(tray).toBeVisible()
    await shot(page, 'phone-390-dark-hidden-tray', false)
    // A dialog grows in as it opens (it starts a little smaller), so a 36 px button reads as 35 on the way in: measure it once it has settled.
    await tray.evaluate((d) => Promise.all(d.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined))).then(() => undefined))
    const trayButtons = await tray.evaluate((d) => Array.from(d.querySelectorAll<HTMLElement>('button')).map((b) => ({ n: b.getAttribute('aria-label') || b.textContent?.trim() || '', h: Math.round(b.getBoundingClientRect().height), w: Math.round(b.getBoundingClientRect().width) })).filter((b) => b.h < 36 || b.w < 36))
    expect(trayButtons, 'tap targets of the hidden list').toEqual([])
    await tray.getByRole('button', { name: 'Done' }).click()
    await toolbar(page).getByRole('button', { name: 'Save' }).click()
    await expect(toolbar(page)).toHaveCount(0)
    await expect(page.getByText('Dashboard arrangement saved')).toBeVisible()
    const after = await reload(phone)
    expect(after.ids).toEqual(wanted)
    await noSideways(page)
    await shot(page, 'phone-390-dark-saved')
    await api(phone, 'DELETE', '/dashboard/layout')
    expect(phone.problems).toEqual([])
  } finally {
    await phone.ctx.close()
  }
})

for (const role of ['manager', 'finance', 'hr', 'staff', 'sales']) {
  test(`${role}@ has the dashboard as it always was: no Customize, no frames, and the layout is never asked for`, async ({ browser }) => {
    const who = await person(browser, `${role}@demo.local`)
    try {
      const { page } = who
      await page.goto('/dashboard')
      await page.waitForTimeout(1500)
      // A role without the Dashboard permission gets the page's own "no access" (or another home page): there is nothing to customize there either.
      if ((await page.locator('[data-widget="welcome"]').count()) > 0) {
        await expect(page.locator('[data-widget="welcome"]')).toBeVisible()
        const ids = await settled(page)
        // Whatever this role may have is in the standard order: the widgets they share with the Super Admin keep its order.
        expect(ids.filter((id) => standard.includes(id))).toEqual(standard.filter((id) => ids.includes(id)))
        await expect(page.locator('[data-handle]')).toHaveCount(0)
        // Only what their own permissions allow is drawn (read from what the server says they hold, not from the page's own rules).
        const me = await api(who, 'GET', '/auth/me')
        const held = new Set<string>((me.data as { permissions: string[] }).permissions)
        const lacks = (...perms: string[]) => !perms.some((p) => held.has(p))
        const none = (why: string, ...drawn: string[]) => expect(ids.filter((id) => drawn.includes(id)), why).toEqual([])
        if (lacks('tasks.view')) none('no to-do widgets without tasks.view', 'assignments', 'calendar', 'tasks-today', 'next-meeting')
        if (lacks('services.view')) none('no service desk without services.view', 'service-desk')
        if (lacks('attendance.view_team', 'attendance.manage')) none('no attendance strip without a team view', 'attendance')
        if (lacks('outreach.view')) none('no customer figures without outreach.view', 'crm-heading', 'crm-customers', 'crm-campaigns', 'crm-sent', 'crm-replies', 'crm-followups')
        if (lacks('customers.view', 'vendors.view', 'billing.view', 'purchases.view', 'inventory.view', 'warranty.view', 'payments.verify', 'rewards.view')) {
          none('no network figures without one of the network permissions', 'network-heading', 'network-note', 'net-sold', 'net-owed', 'net-payable', 'net-purchases', 'net-distributors', 'net-dealers', 'net-vendors', 'net-stock', 'net-claims', 'net-checks', 'net-gifts', 'net-reward-points', 'net-coupons', 'net-trend', 'net-inside')
        }
        if (role !== 'finance') none('the money position is for Finance', 'money-cash', 'money-owed', 'money-payable', 'money-expenses')
        else expect(ids, 'Finance has the money position').toContain('money-owed')
        await shot(page, `${role}-1440`, false)
      }
      await expect(customizeButton(page)).toHaveCount(0)
      expect(who.seen.filter((s) => isLayout(s)), 'the browser never asks for a layout').toEqual([])
      // And the server refuses them if they ask behind the page.
      const refused = await api(who, 'PUT', '/dashboard/layout', { widgets: [{ id: 'welcome', hidden: true, span: 12 }] })
      expect(refused.status).toBe(403)
      expect(refused.error?.message).toBe('Only the Super Admin can customize the dashboard')
      expect(who.problems, who.problems.join('\n')).toEqual([])
    } finally {
      await who.ctx.close()
    }
  })
}

test('vendor@ meets the partner portal: no dashboard, no Customize, no layout request', async ({ browser }) => {
  const who = await person(browser, 'vendor@demo.local')
  try {
    await who.page.goto('/dashboard')
    await who.page.waitForTimeout(1500)
    await expect(customizeButton(who.page)).toHaveCount(0)
    await expect(who.page.locator('[data-widget]')).toHaveCount(0)
    expect(who.seen.filter((s) => isLayout(s))).toEqual([])
    expect(who.problems, who.problems.join('\n')).toEqual([])
  } finally {
    await who.ctx.close()
  }
})

// ---------- found in review: focus, double-clicks, keyboard saving, the Back button, narrow widths, a stale tab, the page heading ----------

/** Back to a clean start: nothing saved, the dashboard in view mode. */
async function fresh() {
  await api(admin, 'DELETE', '/dashboard/layout')
  await openDashboard(admin)
}

async function discardIfAsked(page: Page) {
  if (!(await toolbar(page).count())) return
  await toolbar(page).getByRole('button', { name: 'Cancel' }).click()
  const ask = page.getByRole('dialog', { name: 'Discard your changes?' })
  if (await ask.count()) await ask.getByRole('button', { name: 'Discard changes' }).click()
  await expect(toolbar(page)).toHaveCount(0)
}

test('closing the list of hidden widgets gives focus back to the Hidden widgets button', async () => {
  const { page } = admin
  await fresh()
  await customize(page)
  await page.getByRole('button', { name: 'Hide Notifications' }).click()
  const opener = toolbar(page).getByRole('button', { name: /Hidden widgets \(1\)/ })
  await opener.click()
  await expect(page.getByRole('dialog', { name: 'Hidden widgets' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Hidden widgets' })).toHaveCount(0)
  await expect(opener, 'Escape').toBeFocused()
  await opener.click()
  await page.getByRole('dialog', { name: 'Hidden widgets' }).getByRole('button', { name: 'Done' }).click()
  await expect(opener, 'Done').toBeFocused()
  await discardIfAsked(page)
})

test('a failed Save or Reset gives focus back to its button and each says what did not happen', async () => {
  const { page } = admin
  await fresh()
  await customize(page)
  await page.getByRole('button', { name: 'Hide Notifications' }).click()
  admin.allow.add(500)
  await page.route(layoutUrl, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'The layout could not be stored just now.' } }) })
  })
  const save = toolbar(page).getByRole('button', { name: 'Save' })
  await save.click()
  await expect(toolbar(page).getByRole('alert')).toHaveText('Not saved. The layout could not be stored just now.')
  await expect(save, 'Save has focus again, not the page').toBeFocused()
  await page.unroute(layoutUrl)

  // Saved for real, then Reset fails.
  await save.click()
  await expect(toolbar(page)).toHaveCount(0)
  await customize(page)
  await page.route(layoutUrl, async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Nothing was removed.' } }) })
  })
  const reset = toolbar(page).getByRole('button', { name: 'Reset to default' })
  await reset.click()
  await page.getByRole('dialog', { name: 'Reset to the standard layout?' }).getByRole('button', { name: 'Reset to default' }).click()
  await expect(toolbar(page).getByRole('alert')).toHaveText('Not reset. Nothing was removed.')
  await expect(reset).toBeFocused()
  await page.unroute(layoutUrl)
  admin.allow.delete(500)
  admin.problems.length = 0
  await discardIfAsked(page)
})

test('a refused Save moves focus to the notice instead of dropping it on the page', async () => {
  const { page } = admin
  await fresh()
  await customize(page)
  await page.getByRole('button', { name: 'Hide Notifications' }).click()
  admin.allow.add(403)
  await page.route(layoutUrl, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Only the Super Admin can customize the dashboard' } }) })
  })
  await toolbar(page).getByRole('button', { name: 'Save' }).click()
  const notice = page.getByRole('alert').filter({ hasText: 'Only the Super Admin can customize the dashboard' })
  await expect(notice).toBeVisible()
  await expect(notice).toBeFocused()
  await page.unroute(layoutUrl)
  admin.allow.delete(403)
  admin.problems.length = 0
})

test('a double-click on Hide, Move later or Show does it once, not twice', async () => {
  const { page } = admin
  await fresh()
  await customize(page)
  const n = (await order(page)).length
  await page.locator('[data-hide="notifications"]').dblclick()
  expect(await order(page), 'one widget hidden').toHaveLength(n - 1)
  await expect(toolbar(page).getByRole('button', { name: /Hidden widgets \(1\)/ })).toBeVisible()

  const before = await order(page)
  await page.locator('[data-move="later:welcome"]').dblclick()
  expect((await order(page)).indexOf('welcome'), 'one place later').toBe(before.indexOf('welcome') + 1)

  await page.locator('[data-hide="calendar"]').click()
  await toolbar(page).getByRole('button', { name: /Hidden widgets \(2\)/ }).click()
  await page.getByRole('dialog', { name: 'Hidden widgets' }).locator('[data-show]').first().dblclick()
  await expect(page.getByRole('dialog', { name: 'Hidden widgets' }).locator('[data-show]'), 'one widget shown, one still hidden').toHaveCount(1)
  await page.keyboard.press('Escape')
  await discardIfAsked(page)
})

test('Ctrl+S saves from anywhere in the list, and only when something has changed', async () => {
  const { page } = admin
  await fresh()
  await customize(page)
  let puts = 0
  page.on('request', (r) => { if (isLayout(r.url()) && r.method() === 'PUT') puts++ })
  // Nothing changed: the key does nothing (and does not open the browser's own Save page dialog).
  await page.locator('[data-handle="recent-activity"]').focus()
  await page.keyboard.press('Control+s')
  await page.waitForTimeout(600)
  expect(puts).toBe(0)
  await expect(toolbar(page)).toBeVisible()

  await page.getByRole('button', { name: 'Hide Notifications' }).click()
  await page.locator('[data-handle="recent-activity"]').focus()
  const put = putOf(page)
  await page.keyboard.press('Control+s')
  const sent = (await put).postDataJSON() as { widgets: { id: string; hidden: boolean }[] }
  expect(sent.widgets.find((w) => w.id === 'notifications')).toMatchObject({ hidden: true })
  await expect(toolbar(page)).toHaveCount(0)
  await expect(customizeButton(page)).toBeFocused()
  expect(puts).toBe(1)
})

test('the browser Back button asks before leaving with changes that are not saved, and leaves no stray step behind', async () => {
  const { page } = admin
  await api(admin, 'DELETE', '/dashboard/layout')
  await page.goto('/leads')
  await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click()
  await expect(page.locator('[data-widget="welcome"]')).toBeVisible()
  await settled(page)
  await customize(page)
  await page.getByRole('button', { name: 'Hide Notifications' }).click()

  // Back: the question, the page stays, the change is still there.
  await page.goBack()
  const ask = page.getByRole('dialog', { name: 'Leave without saving?' })
  await expect(ask).toBeVisible()
  await expect(page).toHaveURL(/\/dashboard$/)
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  await expect(toolbar(page).getByText('You have changes that are not saved.')).toBeVisible()
  await expect(page.locator('[data-widget="notifications"]')).toHaveCount(0)

  // Back again, and this time leave.
  await page.goBack()
  await page.getByRole('dialog', { name: 'Leave without saving?' }).getByRole('button', { name: 'Leave without saving' }).click()
  await expect(page).toHaveURL(/\/leads/)

  // Forward: the dashboard is as saved (nothing saved yet), Customize is a button again.
  await page.goForward()
  await expect(customizeButton(page)).toBeVisible()
  await expect(page.locator('[data-widget="notifications"]')).toBeVisible()

  // After a Save one Back is enough: no step of the guard is left in the history.
  await customize(page)
  await page.getByRole('button', { name: 'Hide Notifications' }).click()
  await toolbar(page).getByRole('button', { name: 'Save' }).click()
  await expect(toolbar(page)).toHaveCount(0)
  await page.goBack()
  await expect(page).toHaveURL(/\/leads/)
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // After Cancel too.
  await page.goForward()
  await customize(page)
  await page.getByRole('button', { name: 'Hide Assignments' }).click()
  await discardIfAsked(page)
  await page.goBack()
  await expect(page).toHaveURL(/\/leads/)

  // A link that is allowed leaves no stray step either.
  await page.goForward()
  await customize(page)
  await page.getByRole('button', { name: 'Hide Assignments' }).click()
  await page.getByRole('link', { name: 'Leads', exact: true }).first().click()
  await page.getByRole('dialog', { name: 'Leave without saving?' }).getByRole('button', { name: 'Leave without saving' }).click()
  await expect(page).toHaveURL(/\/leads/)
  await page.goBack()
  await expect(page).toHaveURL(/\/dashboard$/)
  await expect(page.locator('[data-widget="welcome"]')).toBeVisible()
})

test('the page keeps a level-one heading when the greeting is hidden, and while arranging', async () => {
  const { page } = admin
  await fresh()
  const h1 = page.getByRole('heading', { level: 1 })
  await expect(h1, 'the greeting is the page heading').toHaveCount(1)
  await expect(h1).toContainText('What are your plans for today?')
  await customize(page)
  // Arranging: the pictures of the widgets are inert (hidden from a screen reader), so the page names itself.
  await expect(page.locator('h1.sr-only')).toHaveText('Dashboard')
  await page.getByRole('button', { name: 'Hide Welcome banner' }).click()
  await toolbar(page).getByRole('button', { name: 'Save' }).click()
  await expect(toolbar(page)).toHaveCount(0)
  await expect(page.locator('[data-widget="welcome"]')).toHaveCount(0)
  await expect(h1, 'a hidden greeting leaves the page with a heading').toHaveCount(1)
  await expect(h1).toHaveText('Dashboard')
  await api(admin, 'DELETE', '/dashboard/layout')
})

test('Today’s plan, the next best action and Quick actions stay readable at One sixth of the row', async () => {
  const { page } = admin
  await fresh()
  await customize(page)
  try {
    for (const id of ['plan', 'next-best', 'quick-actions']) await page.locator(`[data-widget="${id}"] select`).first().selectOption({ label: 'One sixth' })
    await toolbar(page).getByRole('button', { name: 'Save' }).click()
    await expect(toolbar(page)).toHaveCount(0)
    await reload(admin)
    await noSideways(page)
    const plan = page.locator('[data-widget="plan"]')
    // No word is broken one letter to a line: the row is nowhere near as tall as a broken one (6000 px), and each title is a few short lines.
    const m = await plan.evaluate((cell) => {
      const c = cell.getBoundingClientRect()
      const items = Array.from(cell.querySelectorAll<HTMLElement>('li'))
      return {
        cellH: Math.round(c.height),
        tallest: Math.max(0, ...items.map((li) => Math.round(li.getBoundingClientRect().height))),
        outside: items.filter((li) => li.getBoundingClientRect().right > c.right + 1 || li.getBoundingClientRect().left < c.left - 1).length,
        buttonsInside: Array.from(cell.querySelectorAll<HTMLElement>('li button')).filter((b) => b.getBoundingClientRect().right > c.right + 1).length,
        items: items.length,
      }
    })
    expect(m.items, 'the plan has its rows').toBeGreaterThan(0)
    expect(m.tallest, 'no row is a tower of single letters').toBeLessThan(340)
    expect(m.outside, 'every row inside the card').toBe(0)
    expect(m.buttonsInside, 'every button inside the card').toBe(0)
    expect(m.cellH, 'the plan is not thousands of pixels tall').toBeLessThan(2400)
    // The next best action gives up its picture rather than break its title into single letters.
    const title = page.locator('[data-widget="next-best"] b').first()
    expect((await title.boundingBox())!.height, 'the title is a few lines').toBeLessThan(260)
    // Quick actions: each title on whole words.
    const quick = await page.locator('[data-widget="quick-actions"] button b').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)))
    for (const h of quick) expect(h, 'a quick action title is at most two lines').toBeLessThan(50)
    await shot(page, 'admin-1440-sixth')
  } finally {
    await api(admin, 'DELETE', '/dashboard/layout')
  }
})

test('a tab that was left open catches up with the arrangement saved elsewhere when it is looked at again', async () => {
  await fresh()
  const { page } = admin
  const other = await admin.ctx.newPage()
  try {
    await other.goto('/dashboard')
    await expect(other.locator('[data-widget="welcome"]')).toBeVisible()
    await settled(other)
    await customize(other)
    await other.getByRole('button', { name: 'Hide Week calendar' }).click()
    await other.keyboard.press('Control+s')
    await expect(toolbar(other)).toHaveCount(0)
    // The first tab has not heard of it yet; coming back to it (the browser tells the page it is visible) brings it up to date.
    await expect(page.locator('[data-widget="calendar"]')).toBeVisible()
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })))
    await expect(page.locator('[data-widget="calendar"]')).toHaveCount(0)
    // Customize starts from what is saved now, not from an old copy.
    await customize(page)
    await toolbar(page).getByRole('button', { name: /Hidden widgets \(1\)/ }).click()
    await expect(page.getByRole('dialog', { name: 'Hidden widgets' }).getByText('Week calendar', { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await discardIfAsked(page)
  } finally {
    await other.close()
    await api(admin, 'DELETE', '/dashboard/layout')
  }
})

test('on a touch screen the page still scrolls in Customize mode, and a widget is carried by its handle', async ({ browser }) => {
  const phone = await person(browser, 'admin@demo.local', true)
  const { page } = phone
  try {
    await openDashboard(phone)
    await customizeButton(page).tap()
    await expect(page.getByRole('heading', { name: 'Customizing your dashboard' })).toBeFocused()
    const cdp = await phone.ctx.newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, y: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] })
    const scrolled = () => page.evaluate(() => Math.round(window.scrollY + (document.querySelector('.app-canvas')?.scrollTop ?? 0)))

    // A swipe that starts on the picture of a widget scrolls the page (the handle alone takes the touch).
    await page.evaluate(() => window.scrollTo(0, 0))
    const top = await scrolled()
    await touch('touchStart', 200, 650)
    for (let k = 1; k <= 12; k++) { await touch('touchMove', 200, 650 - k * 33); await page.waitForTimeout(16) }
    await touch('touchEnd', 200, 250)
    await page.waitForTimeout(700)
    expect(await scrolled(), 'the page scrolled with a finger').toBeGreaterThan(top + 100)

    // Two small tiles sit side by side on a phone: carry the first one onto the second by its handle.
    await page.locator('[data-handle="rev-today"]').scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    const centre = async (sel: string) => { const b = (await page.locator(sel).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
    const h = await centre('[data-handle="rev-today"]')
    const from = await centre('[data-widget="rev-today"]')
    const onto = await centre('[data-widget="rev-collected"]')
    const before = await order(page)
    expect(before.indexOf('rev-today')).toBeLessThan(before.indexOf('rev-collected'))
    await touch('touchStart', h.x, h.y)
    await page.waitForTimeout(60)
    for (let k = 1; k <= 20; k++) { await touch('touchMove', h.x + ((onto.x - from.x) * k) / 20, h.y + ((onto.y - from.y) * k) / 20); await page.waitForTimeout(25) }
    await page.waitForTimeout(200)
    await touch('touchEnd', onto.x, onto.y)
    await expect.poll(async () => { const now = await order(page); return now.indexOf('rev-collected') < now.indexOf('rev-today') }, { message: 'the tile was carried past its neighbour by touch' }).toBe(true)
    await expect(toolbar(page).getByText('You have changes that are not saved.')).toBeVisible()
    await discardIfAsked(page)
    expect(phone.problems, phone.problems.join('\n')).toEqual([])
  } finally {
    await api(phone, 'DELETE', '/dashboard/layout')
    await phone.ctx.close()
  }
})

// ---------- second review: correctness, privacy and truthfulness (run with --grep "review:") ----------

/** Answers the layout request of the next loads with exactly what is given (the server never sends these shapes; a proxy or another build might). */
async function serveLayout(page: Page, data: unknown) {
  await page.route(layoutUrl, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) })
  })
}
const saved = (widgets: unknown) => ({ layout: { version: 1, widgets, updatedAt: '2027-01-01T00:00:00.000Z' }, canCustomize: true })

test('review: a layout that arrives in a bad shape is never drawn from: the standard dashboard appears and the page stays whole', async () => {
  const { page } = admin
  await fresh()
  const { ids: base } = await openDashboard(admin)
  expect(base.length).toBeGreaterThan(20)
  const rest = (id: string) => base.filter((x) => x !== id)

  const cases: { name: string; data: unknown; check: (ids: string[]) => Promise<void> | void; customize?: boolean }[] = [
    { name: 'null, numbers, text and lists among the entries', data: saved([null, 5, 'welcome', [], true, { id: 'rev-today', hidden: false, span: 12 }]), check: (ids) => { expect(ids).toEqual(['rev-today', ...rest('rev-today')]) } },
    { name: 'a width that is not one of the seven', data: saved([{ id: 'rev-billed', hidden: false, span: 5 }]), check: async (ids) => {
      expect(ids).toEqual(base)
      expect(await page.locator('[data-widget="rev-billed"]').getAttribute('class')).not.toContain('undefined')
    } },
    { name: 'hidden as text', data: saved([{ id: 'quick-actions', hidden: 'true', span: 4 }]), check: (ids) => { expect(ids).toEqual(base) } },
    { name: 'the same widget twice', data: saved([{ id: 'welcome', hidden: false, span: 12 }, { id: 'welcome', hidden: true, span: 6 }]), check: async (ids) => {
      expect(ids).toEqual(base)
      expect(await share(page, 'welcome'), 'the first of the two wins').toBeGreaterThan(0.97)
    } },
    { name: '200 entries', data: saved(Array.from({ length: 200 }, (_, i) => ({ id: `x${i}`, hidden: false, span: 6 }))), check: (ids) => { expect(ids).toEqual(base) } },
    { name: 'widgets that are not a list', data: saved({ id: 'welcome' }), check: (ids) => { expect(ids).toEqual(base) } },
    { name: 'widgets as text', data: saved('welcome'), check: (ids) => { expect(ids).toEqual(base) } },
    { name: 'widgets null', data: saved(null), check: (ids) => { expect(ids).toEqual(base) } },
    { name: 'a layout that is a number', data: { layout: 7, canCustomize: true }, check: (ids) => { expect(ids).toEqual(base) } },
    { name: 'no answer at all (data null): the standard dashboard, and nothing to customize', data: null, customize: false, check: (ids) => { expect(ids).toEqual(base) } },
  ]
  for (const c of cases) {
    await serveLayout(page, c.data)
    await page.reload()
    await expect(page.locator('[data-widget="welcome"]'), c.name).toBeVisible()
    await c.check(await settled(page))
    if (c.customize === false) await expect(customizeButton(page), c.name).toHaveCount(0)
    else await expect(customizeButton(page), c.name).toBeVisible()
    await page.unroute(layoutUrl)
  }

  // What is sent on Save is well formed whatever came in: the entries that made no sense are not carried along.
  await serveLayout(page, saved([{ id: 'money-cash', hidden: true, span: 5 }, null, { id: 'rev-today', hidden: false, span: 12 }]))
  await page.reload()
  await expect(page.locator('[data-widget="welcome"]')).toBeVisible()
  await settled(page)
  await customize(page)
  await page.getByRole('button', { name: 'Hide Quick actions' }).click()
  const put = putOf(page)
  await toolbar(page).getByRole('button', { name: 'Save' }).click()
  const sent = (await put).postDataJSON() as { widgets: { id: string; hidden: boolean; span: number }[] }
  for (const w of sent.widgets) {
    expect([2, 3, 4, 6, 8, 9, 12], `${w.id} has one of the seven widths`).toContain(w.span)
    expect(typeof w.hidden).toBe('boolean')
  }
  expect(new Set(sent.widgets.map((w) => w.id)).size, 'each widget once').toBe(sent.widgets.length)
  await expect(page.getByText('Dashboard arrangement saved')).toBeVisible()
  await page.unroute(layoutUrl)
  await api(admin, 'DELETE', '/dashboard/layout')
})

test('review: signing out and signing in as someone else in the same tab never shows the first person’s arrangement', async () => {
  const { page } = admin
  await fresh()
  // The Super Admin hides Notifications (a widget everyone has) and it is saved on the server.
  expect((await api(admin, 'PUT', '/dashboard/layout', { widgets: [{ id: 'notifications', hidden: true, span: 4 }] })).status).toBe(200)
  const { ids } = await openDashboard(admin)
  expect(ids).not.toContain('notifications')

  const signOutAndIn = async (email: string) => {
    await page.getByRole('button', { name: 'Account menu' }).click()
    await page.getByRole('menuitem', { name: 'Sign out' }).click()
    await page.waitForURL(/\/login/)
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').and(page.locator('input')).fill(process.env.E2E_PASSWORD || '')
    await page.getByRole('button', { name: /sign in/i }).click()
    await page.waitForURL((u) => !u.pathname.startsWith('/login'))
    await page.keyboard.press('Escape')
  }
  const toDashboard = async () => {
    // Inside the app (no reload), so what the page remembers from the person before is what it has.
    await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click()
    await expect(page.locator('[data-widget="welcome"]')).toBeVisible()
    return settled(page)
  }

  // Someone else, same tab: Notifications is there, nothing to customize, and the layout was never asked for.
  await signOutAndIn('manager@demo.local')
  const mark = admin.seen.length
  const theirs = await toDashboard()
  expect(theirs, 'their own dashboard, not the Super Admin’s arrangement').toContain('notifications')
  await expect(customizeButton(page)).toHaveCount(0)
  expect(admin.seen.slice(mark).filter((s) => /\/dashboard\/layout/.test(s)), 'no layout request for someone else').toEqual([])

  // The Super Admin again: the server's arrangement, asked for again.
  await signOutAndIn('admin@demo.local')
  const again = await toDashboard()
  expect(again).not.toContain('notifications')
  await expect(customizeButton(page)).toBeVisible()
  await api(admin, 'DELETE', '/dashboard/layout')
})

test('review: what the page says about the arrangement is true: it is for this login only, and hiding takes nothing away', async () => {
  const { page } = admin
  await fresh()
  await customize(page)
  const intro = page.locator('p', { hasText: 'Drag a widget by its handle' })
  await expect(intro).toContainText(/saved for your login only/i)
  await expect(intro).toContainText(/nobody else/i)
  await expect(intro).toContainText(/does not delete any data or change a figure/i)
  await expect(intro).not.toContainText(/everyone|whole company|shared|all users|your team/i)
  await discardIfAsked(page)
})

test('review: widgets that fetch their own figures ask for nothing while hidden', async () => {
  await fresh()
  const isBoard = (s: string) => /\/attendance\/board/.test(s)
  const isNet = (s: string) => /\/partners\/dashboard/.test(s)
  expect(admin.seen.some(isBoard), 'the standard dashboard asks for the attendance board').toBe(true)
  expect(admin.seen.some(isNet), 'and for the partner network figures').toBe(true)
  const hide = ['attendance', 'network-heading', 'network-note', 'net-sold', 'net-owed', 'net-payable', 'net-purchases', 'net-distributors', 'net-dealers', 'net-vendors', 'net-stock', 'net-claims', 'net-checks', 'net-gifts', 'net-reward-points', 'net-coupons', 'net-trend', 'net-inside']
  expect((await api(admin, 'PUT', '/dashboard/layout', { widgets: hide.map((id) => ({ id, hidden: true, span: 12 })) })).status).toBe(200)
  const mark = admin.seen.length
  const { ids } = await reload(admin)
  for (const id of hide) expect(ids).not.toContain(id)
  expect(admin.seen.slice(mark).filter(isBoard), 'no attendance request for a hidden widget').toEqual([])
  expect(admin.seen.slice(mark).filter(isNet), 'no network request for hidden widgets').toEqual([])
  expect(admin.seen.slice(mark).some(isDash), 'what the visible widgets share is still asked for').toBe(true)
  await api(admin, 'DELETE', '/dashboard/layout')
})
