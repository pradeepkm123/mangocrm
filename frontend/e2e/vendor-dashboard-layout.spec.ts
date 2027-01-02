import { test, expect, PASSWORD, signIn } from './fixtures'
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'

/**
 * A vendor's Overview under strain: crores in the tiles, long bill numbers with no place to break, widths from 390 to 1920, a keyboard,
 * a login that may see money but not approve it, a refresh that fails, and a sign-out on a shared computer. The server's own reply is
 * stretched in the browser where a test needs amounts no demo company holds; the overdue filter is tried on real bills.
 * It signs in fifteen times: under the limit of 30 per 15 minutes (a second run on the same backend within that time would pass it).
 * Set VDASH_SHOTS to a folder to take screenshots. Set VDASH_FONT_DIR to a folder holding the app's web font (font.css and its woff2
 * files, as Google Fonts serves them) to measure widths in that font; without it the fallback font is used.
 */

const SHOTS = process.env.VDASH_SHOTS || ''
const FONT_DIR = process.env.VDASH_FONT_DIR || ''
const tag = String(Date.now())
const DAY = 864e5
const iso = (days: number) => new Date(Date.now() + days * DAY).toISOString()
const DASH = '**/api/v1/portal/vendor/dashboard'
/** ₹22,42,06,760.00 in paise: ten crore and more, the widest amount the tiles are asked to hold here. */
const CRORES = 22_420_676_000
/** 37 characters with no place to break (the bill number field takes 60). */
const LONG = `ACMEINV${'1234567890'.repeat(3)}`
const UTR = 'NR12027010200456789012'
const oid = (i: number) => `6a000000000000000000${String(i).padStart(4, '0')}`

// The fonts never leave this machine (their request can stall a page load): a context that does not intercept requests (so that the browser
// cache works as it does for a user) finds no such host; the others answer the request themselves.
test.use({ launchOptions: { args: ['--host-resolver-rules=MAP fonts.googleapis.com 0.0.0.0, MAP fonts.gstatic.com 0.0.0.0'] } })

async function fonts(ctx: BrowserContext) {
  await ctx.route(/^https:\/\/fonts\.googleapis\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: FONT_DIR ? readFileSync(`${FONT_DIR}/font.css`, 'utf8') : '' }))
  await ctx.route(/^https:\/\/fonts\.gstatic\.com\//, (r) => {
    const file = `${FONT_DIR}/${r.request().url().split('/').pop()}`
    return FONT_DIR && existsSync(file) ? r.fulfill({ status: 200, contentType: 'font/woff2', headers: { 'access-control-allow-origin': '*' }, body: readFileSync(file) }) : r.abort()
  })
}

type Who = { ctx: BrowserContext; page: Page; auth: () => Record<string, string> }
async function open(browser: Browser, email: string, { viewport = { width: 1440, height: 900 }, intercept = true } = {}): Promise<Who> {
  const ctx = await browser.newContext({ viewport })
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  if (intercept) await fonts(ctx)
  const page = await ctx.newPage()
  let bearer = ''
  page.on('request', (r) => { const a = r.headers().authorization; if (a && r.url().includes('/api/v1/')) bearer = a })
  await signIn(page, email)
  return { ctx, page, auth: () => ({ authorization: bearer }) }
}
async function api<T = unknown>(w: Who, headers: Record<string, string>, method: 'get' | 'post', path: string, data?: unknown): Promise<T> {
  const res = await w.page.request[method](`/api/v1${path}`, { headers, data })
  const text = await res.text()
  if (!res.ok()) throw new Error(`${method.toUpperCase()} ${path} → ${res.status()} ${text.slice(0, 300)}`)
  return (JSON.parse(text) as { data: T }).data
}

/* eslint-disable @typescript-eslint/no-explicit-any -- the reply is edited field by field */
/** The server's own reply with the long numbers and large amounts a real account can hold put into it. */
function stretch(d: any) {
  d.attention = []
  Object.assign(d.money, {
    purchased: CRORES, paid: CRORES, outstanding: CRORES, bills: 9,
    overdue: { count: 2, amount: CRORES },
    billedThisMonth: { amount: CRORES, count: 3 },
    paidThisMonth: { amount: CRORES, count: 2 },
    oldestUnpaid: { id: oid(1), number: 'PUR/26-27/00001', billNo: LONG, date: iso(-400), balance: CRORES, days: 400 },
    payPace: { days: 34.5, bills: 12 },
    payments: [1, 2, 3, 4].map((i) => ({ id: oid(10 + i), amount: CRORES, mode: 'Bank transfer', reference: UTR, paidAt: iso(-i), bill: { id: oid(i), number: `PUR/26-27/0000${i}`, billNo: i === 4 ? LONG : `SV/2026-27/004${i}` } })),
    recentBills: [1, 2, 3].map((i) => ({ id: oid(i), number: `PUR/26-27/0000${i}`, billNo: LONG, date: iso(-i), dueDate: iso(20), status: 'Unpaid', total: CRORES, paid: 0, balance: CRORES, orderId: null, overdue: false })),
    dueSoon: { days: 14, count: 2, amount: CRORES, items: [1, 2].map((i) => ({ id: oid(i), number: `PUR/26-27/0000${i}`, billNo: LONG, dueDate: iso(i), balance: CRORES })) },
    credit: { ...d.money.credit, days: 30, limit: CRORES, available: CRORES, requestWaiting: false },
  })
  Object.assign(d.orders, {
    open: 5, waiting: 0, quotes: { toQuote: 1, quoted: 0 },
    recent: [1, 2, 3].map((i) => ({ id: oid(20 + i), number: `PO-2026-000${i}`, date: iso(-i), expectedAt: iso(10), status: 'open', total: CRORES, lines: 2, received: 'none', vendorState: 'accepted', terms: 'credit', creditDays: 30 })),
    transit: { total: 2, late: 1, items: [1, 2].map((i) => ({ orderId: oid(20 + i), orderNumber: `PO-2026-000${i}`, shipmentId: oid(30 + i), carrier: 'Road transport', trackingNo: UTR, dispatchedOn: iso(-5).slice(0, 10), expectedOn: iso(-2).slice(0, 10), status: 'dispatched', statusLabel: 'Dispatched', late: i === 1, hasInvoice: false })) },
  })
  d.claims = { open: { count: 2, amount: CRORES }, toAnswer: { count: 1, amount: CRORES }, agreed: { count: 1, amount: 0 }, disputed: { count: 0, amount: 0 }, items: [1, 2].map((i) => ({ id: oid(40 + i), number: `CLM-2026-000${i}`, kind: 'shortage', state: i === 1 ? 'open' : 'acknowledged', amount: CRORES, createdAt: iso(-i) })) }
  d.sales = { totals: { sent: 30, market: 10, sold: 18, back: 2 }, soldPct: 60, last30: { days: 30, sent: 5, sold: 3 }, top: [{ productId: oid(50), name: 'Bullet Camera', sent: 3, sold: 1 }] }
}

/** Opens the Overview with the stretched reply (`more` changes it further). */
async function strained(page: Page, more: (d: any) => void = () => {}) {
  await page.unroute(DASH)
  await page.route(DASH, async (r) => {
    const res = await r.fetch()
    const body = await res.json()
    stretch(body.data)
    more(body.data)
    await r.fulfill({ response: res, json: body })
  })
  await page.goto('/portal')
  await expect(page.getByRole('region', { name: 'Needs your attention' })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const card = (page: Page, title: string) => page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) })
const tile = (page: Page, label: string) => page.locator('a', { has: page.locator('p', { hasText: new RegExp(`^${label}$`) }) })
/** How many lines a piece of text takes. */
const lines = (l: Locator) => l.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size })
const noSideways = async (page: Page) => {
  const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, win: window.innerWidth }))
  expect(Math.max(w.doc, w.body), `wider than the screen: ${JSON.stringify(w)}`).toBeLessThanOrEqual(w.win)
}
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  // The portal scrolls inside its own frame, so the whole page is shown by making the window tall for a moment.
  const vp = page.viewportSize()!
  await page.setViewportSize({ width: vp.width, height: 2600 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
  await page.setViewportSize(vp)
}

let owner = '', reader = '', creditAsked = false
const RECENT = 26

test.describe('A vendor’s overview under strain', () => {
  // Not serial: the tests do not build on one another, so one that fails does not hide the next.
  test.describe.configure({ mode: 'default', timeout: 180_000 })
  test.use({ actionTimeout: 30_000 })

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(420_000)
    const admin = await open(browser, 'admin@demo.local')
    try {
      const H = admin.auth()
      const post = <T>(path: string, data?: unknown, headers = H) => api<T>(admin, headers, 'post', path, data)
      const join = async (link: string) => (await post<{ accessToken: string }>('/auth/accept-invite', { token: new URL(link).searchParams.get('token') || '', password: PASSWORD })).accessToken
      const v = await post<{ id: string }>('/billing/vendors', { name: `Layout Traders ${tag}`, phone: `98410${tag.slice(-5)}`, creditDays: 30, creditLimit: 50000 })
      owner = `layout.${tag}.owner@example.com`
      const add = await post<{ devInviteLink: string }>(`/partners/vendor/${v.id}/logins`, { name: 'Owner at Layout', email: owner })
      const V = { authorization: `Bearer ${await join(add.devInviteLink)}` }
      // A login of its own role: it may see money, not approve it.
      const role = await post<{ id: string }>('/portal/team/roles', { name: 'Money reader', permissions: ['money.view'] }, V)
      reader = `layout.${tag}.reader@example.com`
      const more = await post<{ devInviteLink: string }>('/portal/team', { name: 'Reader at Layout', email: reader, roleId: role.id }, V)
      await join(more.devInviteLink)
      // Two bills long overdue, then more newer ones than a page of the Bills list holds.
      const bill = (rupees: number, date: number, due: number) => post('/billing/purchases', { vendorId: v.id, date: iso(date), dueDate: iso(due), items: [{ name: 'Lot', qty: 1, unitPrice: rupees, gstRate: 0 }] })
      await bill(2000, -60, -30)
      await bill(3000, -50, -20)
      for (let i = 0; i < RECENT; i += 1) await bill(100, -1, 20)
      await post(`/procure/vendors/${v.id}/credit-requests`, { additional: 20000, reason: 'A big job' })
      creditAsked = true
    } finally { await admin.ctx.close() }
  })

  test('after the overview is read, the browser keeps nothing of it to give back without a sign-in', async ({ browser }) => {
    const w = await open(browser, owner, { intercept: false })
    const { page } = w
    try {
      const [res] = await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/portal/vendor/dashboard' && r.ok()), page.goto('/portal')])
      expect(res.headers()['cache-control']).toBe('private, no-store')
      await expect(page.getByRole('region', { name: 'Needs your attention' })).toBeVisible()
      // What anyone at this computer can ask for afterwards, with no sign-in at all.
      const status = await page.evaluate(() => fetch('/api/v1/portal/vendor/dashboard', { cache: 'only-if-cached', mode: 'same-origin', credentials: 'omit' }).then((r) => r.status, () => 0))
      expect(status, 'the reply is not in the browser cache').not.toBe(200)
    } finally { await w.ctx.close() }
  })

  test('a login that may not approve money is not asked to answer the credit request', async ({ browser }) => {
    expect(creditAsked).toBe(true)
    const r = await open(browser, reader)
    try {
      await r.page.goto('/portal')
      const credit = tile(r.page, 'Credit you give us')
      await expect(credit).toContainText('We ask for more: waiting for an approver')
      await expect(credit).not.toContainText('answer it')
      await expect(credit.locator('p').nth(1)).not.toHaveClass(/text-warn/)
      await credit.click()
      await expect(r.page.getByRole('heading', { name: 'Credit', level: 1 })).toBeVisible()
      await expect(r.page.getByRole('heading', { name: 'We ask for more credit' })).toBeVisible()
      await expect(r.page.getByRole('button', { name: 'Answer' })).toHaveCount(0)
      await expect(r.page.getByText('Waiting for an approver')).toBeVisible()
      await shot(r.page, 'reader-credit')
    } finally { await r.ctx.close() }
    const o = await open(browser, owner)
    try {
      await o.page.goto('/portal')
      await expect(tile(o.page, 'Credit you give us')).toContainText('We ask for more: answer it')
      await tile(o.page, 'Credit you give us').click()
      await expect(o.page.getByRole('button', { name: 'Answer' })).toBeVisible()
    } finally { await o.ctx.close() }
  })

  test('“2 overdue bills” opens the overdue bills, however many newer ones there are', async ({ browser }) => {
    const w = await open(browser, owner)
    const { page } = w
    try {
      await page.goto('/portal')
      await expect(tile(page, 'Overdue')).toHaveAttribute('href', '/portal/bills?overdue=1')
      await card(page, 'Next payments due').getByRole('link', { name: /2 overdue bills worth/ }).click()
      await expect(page).toHaveURL(/\/portal\/bills\?overdue=1$/)
      await expect(page.locator('tbody tr')).toHaveCount(2)
      await expect(page.locator('tbody tr').getByText('Overdue', { exact: true })).toHaveCount(2)
      await shot(page, 'bills-overdue')
      // All the bills are one press away, and back again.
      await page.getByRole('radio', { name: 'All bills' }).click()
      await expect(page).toHaveURL(/\/portal\/bills$/)
      await expect(page.locator('tbody tr')).toHaveCount(25)
      await page.getByRole('radio', { name: 'Overdue' }).click()
      await expect(page.locator('tbody tr')).toHaveCount(2)
    } finally { await w.ctx.close() }
  })

  test('payments: the reference and the bill number are wholly in sight, and stay so after a Tab pass', async ({ browser }) => {
    const w = await open(browser, owner)
    const { page } = w
    try {
      for (const width of [1440, 1366, 1024, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await strained(page)
        const list = card(page, 'Payments received')
        await expect(list.getByRole('listitem')).toHaveCount(4)
        const cut = () => list.evaluate((el) => [...el.querySelectorAll<HTMLElement>('li *')].filter((x) => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).overflowX !== 'visible').map((x) => x.textContent))
        const outside = () => list.evaluate((el) => [...el.querySelectorAll('li a')].filter((a) => { const box = a.closest('li')!.getBoundingClientRect(); return [...a.getClientRects()].some((r) => r.left < box.left - 1 || r.right > box.right + 1) }).map((a) => a.textContent))
        expect(await cut(), `${width}: text cut off`).toEqual([])
        expect(await outside(), `${width}: a bill number out of sight`).toEqual([])
        await list.getByRole('region').focus()
        for (let i = 0; i < 4; i += 1) await page.keyboard.press('Tab')
        expect(await list.evaluate((el) => [...el.querySelectorAll<HTMLElement>('*')].filter((x) => x.scrollLeft > 0).length), `${width}: rows scrolled sideways by Tab`).toBe(0)
        await expect(list).toContainText(UTR)
        await shot(page, `payments-${width}`)
      }
    } finally { await w.ctx.close() }
  })

  test('a tile’s money stays on one line at every width, sized by the tile and not the window', async ({ browser }) => {
    const w = await open(browser, owner)
    const { page } = w
    try {
      // A short bill number here: this is about the amounts (long numbers have their own test).
      await strained(page, (d) => { d.money.oldestUnpaid.billNo = 'SV/2026-27/0001' })
      const broken: string[] = []
      for (const width of [1920, 1480, 1440, 1366, 1290, 1280, 1100, 1024, 900, 768, 390, 360]) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(150)
        for (const label of ['Due to you', 'Overdue', 'Billed this month', 'Paid this month', 'Paid to you', 'Oldest unpaid bill', 'We take to pay', 'Credit you give us']) {
          const figure = tile(page, label).locator('p').nth(1)
          const size = await figure.evaluate((el) => ({ px: getComputedStyle(el).fontSize, over: el.scrollWidth - el.clientWidth }))
          if ((await lines(figure)) !== 1 || size.over > 1) broken.push(`${width} ${label} (${size.px})`)
        }
        await noSideways(page)
        if ([1366, 390].includes(width)) await shot(page, `tiles-${width}`)
      }
      expect(broken).toEqual([])
    } finally { await w.ctx.close() }
  })

  test('a long bill number with no place to break wraps: over no amount, and no wider than the screen', async ({ browser }) => {
    const w = await open(browser, owner)
    const { page } = w
    try {
      for (const width of [1366, 1024, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await strained(page)
        await expect(card(page, 'Latest bills').getByRole('listitem')).toHaveCount(3)
        await noSideways(page)
        for (const title of ['Latest bills', 'Next payments due']) {
          const over = await card(page, title).evaluate((el) => [...el.querySelectorAll('li')].filter((li) => {
            const range = document.createRange()
            range.selectNodeContents(li.querySelector('a')!)
            const amount = li.querySelector('b')!.getBoundingClientRect()
            return [...range.getClientRects()].some((r) => r.right > amount.left + 1 && r.left < amount.right - 1 && r.bottom > amount.top + 1 && r.top < amount.bottom - 1)
          }).length)
          expect(over, `${width} ${title}: rows whose number runs into the amount`).toBe(0)
        }
        await shot(page, `long-${width}`)
      }
    } finally { await w.ctx.close() }
  })

  test('“Open orders” opens the orders, whatever waits elsewhere', async ({ browser }) => {
    const w = await open(browser, owner)
    const { page } = w
    try {
      await strained(page)
      // One request to quote, no order waiting: the requests have their own chip; this tile is the orders.
      await expect(tile(page, 'Open orders')).toHaveAttribute('href', '/portal/orders')
    } finally { await w.ctx.close() }
  })

  test('the keyboard goes down the page as it is drawn', async ({ browser }) => {
    const w = await open(browser, owner)
    const { page } = w
    try {
      await strained(page)
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(150)
        const back = await card(page, 'Bills by age').evaluate((el) => {
          const at = [...el.parentElement!.children].map((c) => { const r = c.getBoundingClientRect(); return { name: c.querySelector('h3')?.textContent || '', x: r.x, y: r.y } })
          return at.slice(1).filter((c, i) => c.y < at[i].y - 2 || (Math.abs(c.y - at[i].y) <= 2 && c.x < at[i].x)).map((c) => c.name)
        })
        expect(back, `${width}: drawn above or left of the card before it`).toEqual([])
      }
    } finally { await w.ctx.close() }
  })

  test('on a phone the all-clear is a sentence and a heading keeps its space', async ({ browser }) => {
    const w = await open(browser, owner, { viewport: { width: 390, height: 844 } })
    const { page } = w
    try {
      await strained(page)
      const clear = page.getByRole('region', { name: 'Needs your attention' })
      expect.soft(await lines(clear.locator('b')), '“Nothing is waiting for you.” on one line').toBe(1)
      await shot(page, 'phone-all-clear')
      // The heading of the products that moved most, when sales-through is the only card of its row.
      await strained(page, (d) => { d.claims = null })
      const heading = card(page, 'Sales-through').locator('h4')
      expect(await heading.evaluate((el) => el.getBoundingClientRect().top - el.parentElement!.previousElementSibling!.getBoundingClientRect().bottom), 'the gap above the heading').toBeGreaterThanOrEqual(8)
      await shot(page, 'phone-sales-alone')
      await page.setViewportSize({ width: 1440, height: 900 })
      expect(await heading.evaluate((el) => Math.abs(el.getBoundingClientRect().top - el.parentElement!.previousElementSibling!.getBoundingClientRect().top)), 'side by side they start level').toBeLessThan(2)
    } finally { await w.ctx.close() }
  })

  test('on a phone every record in a list, and “Try again”, is a 44 px target', async ({ browser }) => {
    const w = await open(browser, owner, { viewport: { width: 390, height: 844 } })
    const { page } = w
    try {
      await strained(page)
      // Every record link: how tall is the part of its row that a finger opens it with.
      const small = await page.evaluate(() => {
        const out: string[] = []
        for (const a of document.querySelectorAll<HTMLAnchorElement>('section li a')) {
          a.scrollIntoView({ block: 'center' })
          const r = a.getClientRects()[0]
          const x = r.left + Math.min(12, r.width / 2)
          let tall = 0
          for (let y = r.top - 60; y <= r.bottom + 60; y += 1) { const hit = document.elementFromPoint(x, y); if (hit && (hit === a || a.contains(hit))) tall += 1 }
          if (tall < 44) out.push(`${a.closest('section')?.querySelector('h3')?.textContent}: ${a.textContent} (${tall} px)`)
        }
        return out
      })
      expect(small).toEqual([])
      // A failed first load: Try again is a 44 px target too.
      await page.unroute(DASH)
      await page.route(DASH, (r) => r.abort())
      await page.reload()
      const again = page.getByRole('alert').getByRole('button', { name: 'Try again' })
      await expect(again).toBeVisible()
      expect((await again.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    } finally { await w.ctx.close() }
  })

  test('the chart card: no focus stop inside a picture, a named column, a button that says what it does', async ({ browser }) => {
    const w = await open(browser, owner)
    const { page } = w
    try {
      await strained(page)
      const chart = card(page, 'Billed and paid, last 6 months')
      await expect(chart.getByRole('img', { name: /Line chart/ })).toBeVisible()
      await expect(chart.locator('[role="img"] [tabindex="0"], [role="img"] [role="application"]')).toHaveCount(0)
      await expect(chart.locator('.sr-only th').first()).toHaveText('Month')
      await chart.getByRole('button', { name: 'Show as table' }).click()
      await expect(chart.getByRole('table')).toContainText('All six months')
      await expect(chart.getByRole('button', { name: 'Show chart' })).not.toHaveAttribute('aria-pressed')
    } finally { await w.ctx.close() }
  })

  test('a stock list cut at the server’s cap says how many of how many it shows', async ({ browser }) => {
    const w = await open(browser, owner)
    const { page } = w
    try {
      // 520 products held, 10 of them out, and only the first rows sent.
      await page.route('**/api/v1/portal/vendor/stock*', async (r) => {
        const res = await r.fetch()
        const body = await res.json()
        const items = [1, 2, 3].map((i) => ({ productId: oid(60 + i), name: `Item ${i}`, sku: '', unit: '', supplied: 0, balance: 0, held: 0, available: 0, lowAt: 0, onOrder: 0, level: 'out' }))
        body.data = { totals: { products: 520, out: 10, low: 3, balance: 0, available: 0, onOrder: 0 }, items }
        await r.fulfill({ response: res, json: body })
      })
      await page.goto('/portal/stock')
      await expect(page.getByText('The first 3 of 520; search for a product to find the others.')).toBeVisible()
      await page.getByRole('radio', { name: 'Out of stock' }).click()
      await expect(page.getByText('The first 3 of 10; search for a product to find the others.')).toBeVisible()
    } finally { await w.ctx.close() }
  })

  test('a refresh that fails keeps the figures on screen and says so', async ({ browser }) => {
    const w = await open(browser, owner)
    const { page } = w
    try {
      await page.clock.install()
      await strained(page)
      await expect(tile(page, 'Due to you')).toBeVisible()
      await page.unroute(DASH)
      await page.route(DASH, (r) => r.abort())
      // Coming back to the window after a while asks again, and this time the server cannot be reached.
      await page.clock.fastForward(60_000)
      await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
      await page.clock.fastForward(10_000)
      await expect(page.getByRole('status').filter({ hasText: 'could not be refreshed' })).toBeVisible()
      await expect(tile(page, 'Due to you')).toContainText('₹22,42,06,760.00')
      await expect(card(page, 'Latest bills')).toBeVisible()
      await shot(page, 'refresh-failed')
      await page.unroute(DASH)
      await page.getByRole('button', { name: 'Try again' }).click()
      await expect(page.getByText('could not be refreshed')).toHaveCount(0)
      await expect(card(page, 'Latest bills')).toBeVisible()
    } finally { await w.ctx.close() }
  })
})
