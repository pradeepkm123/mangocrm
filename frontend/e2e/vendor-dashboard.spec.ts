import { test, expect, PASSWORD, signIn } from './fixtures'
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * A vendor's Overview (the partner portal's first page, GET /portal/vendor/dashboard): every block is counted from the records and the
 * page shows the server's own numbers; each block ends in a link to its full page; a long list scrolls inside its card; nothing runs
 * off the side at 1440, 768 and 390 wide, in the light and in the dark; a login whose role does not open a page is never sent its block;
 * and a brand-new vendor gets honest empty blocks. Everything is made up and made here through the product's own routes (a vendor, its
 * orders, bills, payments, a request for quotation, a claim, a message); the demo vendor login is only read.
 * Set VDASH_SHOTS to a folder to take screenshots. It signs in six times: well under the limit of 30 per 15 minutes.
 */

const SHOTS = process.env.VDASH_SHOTS || ''
const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//
const tag = String(Date.now())
const DAY = 864e5
/** A day in India `days` from now, YYYY-MM-DD. */
const ymd = (days: number) => new Date(Date.now() + 5.5 * 36e5 + days * DAY).toISOString().slice(0, 10)
const iso = (days: number) => new Date(Date.now() + days * DAY).toISOString()
/** A date as the page writes it (India time): '3 Jan 2027'. */
const dateText = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' })
/** A month as the chart's axis names it: 'Jan 2027'. */
const monthShort = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'short', year: 'numeric' })
/** A month as the page names it in full: 'January 2027'. */
const monthLong = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' })
/** '1 day', '10 days', as the page counts them. */
const days = (d: number) => `${d.toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${d === 1 ? 'day' : 'days'}`
/** Money as the page writes it: paise in, '₹1,180.00' out. */
const rs = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

type Who = { ctx: BrowserContext; page: Page; auth: () => Record<string, string> }
type Dash = {
  today: string
  attention: { key: string; count: number; id?: string }[]
  others: { key: string; count: number }[]
  money: null | {
    purchased: number; paid: number; credited: number; outstanding: number; bills: number; overdue: { count: number; amount: number }
    reconcile: { opening: number; paidBefore: number; other: number }
    billedThisMonth: { amount: number; count: number }; paidThisMonth: { amount: number; count: number }
    oldestUnpaid: null | { id: string; days: number; balance: number }; payPace: null | { days: number; bills: number; capped: boolean }
    age: { key: string; count: number; amount: number }[]; months: { month: string; billed: number; paid: number }[]
    dueSoon: { count: number; amount: number; items: { id: string }[] }; payments: { id: string; bills: number }[]; paymentsMore: boolean; recentBills: { id: string }[]
    ahead: { bills: { count: number; amount: number; from: string | null }; payments: { count: number; amount: number; from: string | null } }
    credit: { days: number; limit: number; available: number | null; requestWaiting: boolean }
  }
  orders: null | { open: number; waiting: number; quotes: { toQuote: number }; pipeline: { key: string; count: number }[]; transit: { total: number; late: number; items: { orderId: string }[] }; recent: { id: string }[]; topItems: { items: unknown[] } }
  stock: null | { totals: { products: number; out: number; low: number }; items: unknown[] }
  claims: null | { open: { count: number }; items: { id: string }[] }
  sales: null | { totals: { sent: number; sold: number } }
}

async function open(browser: Browser, email: string, viewport = { width: 1440, height: 900 }): Promise<Who> {
  const ctx = await browser.newContext({ viewport })
  // The month-end backup reminder opens a dialog over an admin's page in the first days of a month: "Remind me later".
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  await ctx.route(FONTS, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
  const page = await ctx.newPage()
  let bearer = ''
  page.on('request', (r) => { const a = r.headers().authorization; if (a && r.url().includes('/api/v1/')) bearer = a })
  await signIn(page, email)
  return { ctx, page, auth: () => ({ authorization: bearer }) }
}

/** The product's own routes, called with a token (the company's, or a vendor login's). */
async function api<T = unknown>(w: Who, headers: Record<string, string>, method: 'get' | 'post', path: string, data?: unknown): Promise<T> {
  // A connection of its own for each call: on a busy machine the server closes an idle kept-alive one (after 5 s) between two calls, and the next call fails with ECONNRESET.
  const res = await w.page.request[method](`/api/v1${path}`, { headers: { ...headers, connection: 'close' }, data })
  const text = await res.text()
  if (!res.ok()) throw new Error(`${method.toUpperCase()} ${path} → ${res.status()} ${text.slice(0, 300)}`)
  return (JSON.parse(text) as { data: T }).data
}

/** Opens the Overview and returns the server's own reply it was drawn from. */
async function overview(page: Page): Promise<Dash> {
  const [res] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/portal/vendor/dashboard' && r.ok()),
    page.goto('/portal'),
  ])
  await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Needs your attention' })).toBeVisible()
  return ((await res.json()) as { data: Dash }).data
}

const card = (page: Page, title: string) => page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) })
const tile = (page: Page, label: string) => page.locator('a', { has: page.locator('p', { hasText: new RegExp(`^${label}$`) }) })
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
const theme = async (page: Page, t: 'light' | 'dark') => {
  await page.evaluate((v) => localStorage.setItem('ui:theme', JSON.stringify(v)), t)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Needs your attention' })).toBeVisible()
}

/** What the "Needs your attention" strip says is what the server sent, each a link. */
async function expectAttention(page: Page, d: Dash) {
  const strip = page.getByRole('region', { name: 'Needs your attention' })
  if (!d.attention.length) {
    // Nothing this login can answer: said so, and what waits for someone else is told, so "nothing is waiting" is never said with something waiting.
    if (d.others.length) await expect(strip).toContainText('Nothing for you to answer.')
    else await expect(strip).toContainText('Nothing is waiting for you.')
    await expect(strip).not.toContainText(d.others.length ? 'Nothing is waiting for you.' : 'Nothing for you to answer.')
    return
  }
  const where: Record<string, string> = { orders: '/portal/orders', credit: '/portal/credit', quotes: '/portal/requests', claims: '/portal/claims', invoices: '/portal/orders', messages: '/portal/messages' }
  const links = strip.getByRole('link')
  await expect(links).toHaveCount(d.attention.length)
  for (const [i, a] of d.attention.entries()) {
    const to = `${where[a.key]}${a.count === 1 && a.id && a.key !== 'credit' && a.key !== 'messages' ? `/${a.id}` : ''}`
    await expect(links.nth(i)).toHaveAttribute('href', to)
    if (a.key !== 'credit') await expect(links.nth(i)).toContainText(String(a.count))
  }
}

/** Every figure on the page is the server's. */
async function expectFigures(page: Page, d: Dash) {
  const m = d.money
  if (m) {
    await expect(tile(page, 'Due to you')).toContainText(rs(Math.max(0, m.outstanding)))
    await expect(tile(page, 'Overdue')).toContainText(rs(m.overdue.amount))
    await expect(tile(page, 'Billed this month')).toContainText(rs(m.billedThisMonth.amount))
    await expect(tile(page, 'Paid this month')).toContainText(rs(m.paidThisMonth.amount))
    await expect(tile(page, 'Paid to you')).toContainText(rs(m.paid))
    await expect(tile(page, 'Paid to you')).toContainText(`Billed ${rs(m.purchased)}`)
    await expect(tile(page, 'Oldest unpaid bill')).toContainText(m.oldestUnpaid ? `${m.oldestUnpaid.days} day` : 'None')
    if (m.payPace) await expect(tile(page, 'We take to pay')).toContainText(days(m.payPace.days))
    else await expect(tile(page, 'We take to pay')).toHaveCount(0)
    const credit = m.credit.days || m.credit.limit || m.credit.requestWaiting
    await expect(tile(page, 'Credit you give us')).toHaveCount(credit ? 1 : 0)
    if (m.credit.limit) await expect(tile(page, 'Credit you give us')).toContainText(rs(m.credit.limit))
    // Bills by age: every row says the server's count and money.
    const ages = card(page, 'Bills by age')
    if (m.age.some((a) => a.count)) for (const a of m.age) await expect(ages).toContainText(rs(a.amount))
    await expect(card(page, 'Next payments due').getByRole('listitem')).toHaveCount(m.dueSoon.items.length)
    await expect(card(page, 'Payments received').getByRole('listitem')).toHaveCount(m.payments.length)
    await expect(card(page, 'Latest bills').getByRole('listitem')).toHaveCount(m.recentBills.length)
    // A list that holds only the first rows of what its heading counts says so, the same way on every card.
    const cut = m.dueSoon.count > m.dueSoon.items.length
    if (cut) await expect(card(page, 'Next payments due')).toContainText(`The first ${m.dueSoon.items.length} of ${m.dueSoon.count.toLocaleString('en-IN')}; the rest are on the Bills page.`)
    else await expect(card(page, 'Next payments due')).not.toContainText('the rest are on the')
    if (m.paymentsMore) await expect(card(page, 'Payments received')).toContainText(`The latest ${m.payments.length}; older ones are on the Payments page.`)
    else await expect(card(page, 'Payments received')).not.toContainText('older ones are on the Payments page')
  } else {
    for (const t of ['Due to you', 'Overdue', 'Billed this month', 'Paid this month', 'Paid to you', 'Oldest unpaid bill', 'We take to pay', 'Credit you give us']) await expect(tile(page, t)).toHaveCount(0)
    for (const t of ['Billed and paid, last 6 months', 'Bills by age', 'Next payments due', 'Payments received', 'Latest bills']) await expect(card(page, t)).toHaveCount(0)
  }
  const o = d.orders
  if (o) {
    await expect(tile(page, 'Open orders')).toContainText(String(o.open))
    await expect(tile(page, 'On the way to us')).toContainText(String(o.transit.total))
    for (const t of ['Orders by stage', 'On the way to us', 'Items we order most', 'Latest orders']) await expect(card(page, t)).toHaveCount(1)
    await expect(card(page, 'Latest orders').getByRole('listitem')).toHaveCount(o.recent.length)
  } else {
    await expect(tile(page, 'Open orders')).toHaveCount(0)
    for (const t of ['Orders by stage', 'Items we order most', 'Latest orders']) await expect(card(page, t)).toHaveCount(0)
  }
  await expect(card(page, 'Stock running low')).toHaveCount(d.stock ? 1 : 0)
  await expect(card(page, 'Claims')).toHaveCount(d.claims ? 1 : 0)
  await expect(card(page, 'Sales-through')).toHaveCount(d.sales ? 1 : 0)
  if (d.claims) await expect(card(page, 'Claims').getByRole('listitem')).toHaveCount(d.claims.items.length)
  await expectAttention(page, d)
}

// ---------------------------------------------------------------------------------------------------------------- the story

let admin: Who
const vendorOf: Record<string, { headers: Record<string, string>; email: string; id: string; partnerId: string }> = {}
let late35 = '', late80 = '', oWait = '', oPart = ''
const books: Record<string, { id: string; number: string }> = {}
const EMAIL = (who: string) => `overview.${tag}.${who}@example.com`

test.describe('A vendor’s overview', () => {
  test.describe.configure({ mode: 'serial', timeout: 180_000 })
  test.use({ actionTimeout: 30_000 })

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(420_000)
    admin = await open(browser, 'admin@demo.local')
    const H = admin.auth()
    const post = <T>(path: string, data?: unknown, headers = H) => api<T>(admin, headers, 'post', path, data)

    /** A vendor of its own with a login that is live (the invitation accepted through the route the page uses). */
    const vendorWithLogin = async (key: string, vendorBody: Record<string, unknown>) => {
      const v = await post<{ id: string }>('/billing/vendors', vendorBody)
      const add = await post<{ devInviteLink: string }>(`/partners/vendor/${v.id}/logins`, { name: `Owner ${key}`, email: EMAIL(key) })
      const token = new URL(add.devInviteLink).searchParams.get('token') || ''
      const acc = await post<{ accessToken: string }>('/auth/accept-invite', { token, password: PASSWORD })
      const headers = { authorization: `Bearer ${acc.accessToken}` }
      const me = await api<{ partner: { id: string } }>(admin, headers, 'get', '/auth/me')
      vendorOf[key] = { headers, email: EMAIL(key), id: v.id, partnerId: String(me.partner.id) }
      return v.id
    }

    const vid = await vendorWithLogin('acme', { name: `Acme Traders ${tag}`, phone: `98400${tag.slice(-5)}`, creditDays: 30, creditLimit: 50000 })
    await vendorWithLogin('fresh', { name: `Fresh Supplies ${tag}`, phone: `98401${tag.slice(-5)}` })
    const V = vendorOf.acme.headers

    // Bills: one 80 days late, one 35 days late (part paid), one 5 days late, two not due (one falls due in 6 days), one paid in full.
    const bill = (rupees: number, date: number, due: number, name: string) => post<{ id: string }>('/billing/purchases', { vendorId: vid, date: iso(date), dueDate: iso(due), items: [{ name, qty: 1, unitPrice: rupees, gstRate: 0 }] })
    late35 = (await bill(2000, -40, -35, 'Lot A')).id
    await bill(1000, -20, -5, 'Lot B')
    await bill(3000, -3, 27, 'Lot C')
    await bill(800, -1, 6, 'Lot D')
    const paid = await bill(1200, -10, 20, 'Lot E')
    late80 = (await bill(5000, -100, -80, 'Lot F')).id
    const pay = (id: string, amount: number) => post(`/billing/purchases/${id}/payments`, { amount, mode: 'Bank transfer' })
    await pay(late35, 500)
    await pay(paid.id, 1200)
    // Nine small payments, so the Payments received list is longer than its card.
    for (let i = 0; i < 9; i += 1) await pay(late80, 10)

    // Orders in different places.
    const cam = await post<{ id: string }>('/products', { name: `Bullet Camera ${tag}`, price: 2500, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0 })
    const cable = await post<{ id: string }>('/products', { name: `Coax roll ${tag}`, price: 500, purchasePrice: 200, gstRate: 18, trackStock: true, openingStock: 0 })
    type PO = { id: string; items: { id: string }[] }
    const order = (items: { productId: string; qty: number; unitPrice: number }[]) => post<PO>('/procure/orders', { vendorId: vid, terms: 'credit', items })
    const waiting = await order([{ productId: cam.id, qty: 1, unitPrice: 1000 }, { productId: cable.id, qty: 2, unitPrice: 200 }])
    const approved = await order([{ productId: cam.id, qty: 1, unitPrice: 1000 }])
    const part = await order([{ productId: cam.id, qty: 3, unitPrice: 1000 }])
    const way = await order([{ productId: cam.id, qty: 2, unitPrice: 1000 }])
    const got = await order([{ productId: cam.id, qty: 1, unitPrice: 1000 }])
    const declined = await order([{ productId: cam.id, qty: 1, unitPrice: 1000 }])
    const claimed = await order([{ productId: cam.id, qty: 2, unitPrice: 1000 }])
    const toNetwork = await order([{ productId: cam.id, qty: 3, unitPrice: 1000 }])
    oWait = waiting.id
    oPart = part.id
    for (const o of [approved, part, way, got, claimed, toNetwork]) await post(`/portal/vendor/orders/${o.id}/accept`, undefined, V)
    await post(`/portal/vendor/orders/${declined.id}/decline`, { reason: 'Out of stock until March' }, V)
    await post(`/portal/vendor/orders/${part.id}/dispatch`, { carrier: 'Road transport', lines: [{ lineId: part.items[0].id, qty: 1 }], dispatchedOn: ymd(-6), expectedOn: ymd(-3) }, V)
    await post(`/portal/vendor/orders/${way.id}/dispatch`, { carrier: 'Road transport', lines: [{ lineId: way.items[0].id, qty: 2 }], expectedOn: ymd(4), invoiceNo: `OV-${tag.slice(-6)}` }, V)
    await post(`/procure/orders/${got.id}/receive`, { items: [{ lineId: got.items[0].id, qty: 1 }] })
    // A claim: two sent, one arrived.
    const sent = await post<{ shipments: { id: string }[] }>(`/portal/vendor/orders/${claimed.id}/dispatch`, { carrier: 'Road transport', lines: [{ lineId: claimed.items[0].id, qty: 2, serials: [`OV${tag}A`, `OV${tag}B`] }], invoiceNo: `OV-${tag.slice(-6)}B` }, V)
    const recv = await post<{ receipts: { id: string }[] }>(`/procure/orders/${claimed.id}/receive`, { shipmentId: sent.shipments[0].id, items: [{ lineId: claimed.items[0].id, qty: 1, serials: [`OV${tag}A`] }] })
    await post('/procure/claims', { receiptId: recv.receipts[0].id, kind: 'shortage', lines: [{ lineId: claimed.items[0].id, serials: [`OV${tag}B`] }] })
    // Sent on to a dealer (sales-through).
    await post(`/procure/orders/${toNetwork.id}/receive`, { items: [{ lineId: toNetwork.items[0].id, qty: 3, serials: [`OV${tag}1`, `OV${tag}2`, `OV${tag}3`] }] })
    const customer = await post<{ id: string }>('/customers', { name: `Dealer Zenith ${tag}`, phone: `98402${tag.slice(-5)}`, company: `Dealer Zenith ${tag}` })
    const dealer = await post<{ id: string }>('/partners/network', { customerId: customer.id, kind: 'dealer' })
    const sale = await post<{ id: string }>('/partners/transfers', { buyerId: dealer.id, lines: [{ productId: cam.id, qty: 3, rate: 2777, serials: [`OV${tag}1`, `OV${tag}2`, `OV${tag}3`] }] })
    await post(`/partners/transfers/${sale.id}/dispatch`, { courier: 'Road transport' })
    // A request for quotation, a request for more credit and a message, all waiting for the vendor.
    await post('/procure/requests', { vendorId: vid, askVendor: true, neededBy: ymd(10), items: [{ productId: cam.id, qty: 10 }] })
    await post(`/procure/vendors/${vid}/credit-requests`, { additional: 20000, reason: 'A big job' })
    await post('/conversations', { to: { kind: 'partner', id: vendorOf.acme.partnerId }, subject: 'Dates', text: 'Please confirm the dates.' })

    // Two logins of the same vendor with narrower roles, made the way the vendor's own Team page makes them.
    const roles = (await api<{ roles: { id: string; key: string }[] }>(admin, V, 'get', '/portal/team')).roles
    for (const key of ['accountant', 'sales']) {
      const add = await post<{ devInviteLink: string }>('/portal/team', { name: `${key} at Acme`, email: EMAIL(key), roleId: roles.find((r) => r.key === key)?.id }, V)
      const token = new URL(add.devInviteLink).searchParams.get('token') || ''
      const acc = await post<{ accessToken: string }>('/auth/accept-invite', { token, password: PASSWORD })
      vendorOf[key] = { headers: { authorization: `Bearer ${acc.accessToken}` }, email: EMAIL(key), id: vid, partnerId: vendorOf.acme.partnerId }
    }
    // A login that may see Acme's orders and answer none of them: a role of its own, made the way the Team page makes it.
    const viewerRole = await post<{ id: string }>('/portal/team/roles', { name: 'Order viewer', permissions: ['orders.view'] }, V)
    const viewerAdd = await post<{ devInviteLink: string }>('/portal/team', { name: 'Viewer at Acme', email: EMAIL('viewer'), roleId: viewerRole.id }, V)
    const viewerAcc = await post<{ accessToken: string }>('/auth/accept-invite', { token: new URL(viewerAdd.devInviteLink).searchParams.get('token') || '', password: PASSWORD })
    vendorOf.viewer = { headers: { authorization: `Bearer ${viewerAcc.accessToken}` }, email: EMAIL('viewer'), id: vid, partnerId: vendorOf.acme.partnerId }

    /** The day `days` from today at `time`, India time, as the staff screen sends a typed pay-by day. */
    const at = (days: number, time = '12:00') => `${ymd(days)}T${time}:00+05:30`
    const lot = (name: string, rupees: number) => [{ name, qty: 1, unitPrice: rupees, gstRate: 0 }]

    // A vendor whose books have every kind of figure: an opening balance, money paid before a bill, a credit note, a part paid and a cancelled bill,
    // a bill due today and one due yesterday, twelve more falling due, and one paid the day after it was made.
    const bid = await vendorWithLogin('books', { name: `Books Traders ${tag}`, phone: `98403${tag.slice(-5)}`, creditDays: 1, creditLimit: 100000, openingBalance: 5000 })
    const made = (rupees: number, date: number, due: string, name: string) => post<{ id: string; number: string }>('/billing/purchases', { vendorId: bid, date: iso(date), dueDate: due, items: lot(name, rupees) })
    for (let i = 1; i <= 12; i += 1) await made(100, -20, at(i), `Soon ${i}`)
    books.today = await made(700, 0, at(0, '00:30'), 'Due today')
    books.fast = await made(300, -1, at(10), 'Paid fast')
    books.yest = await made(500, -2, at(-1), 'Due yesterday')
    books.partly = await made(2000, -4, at(-2), 'Part paid')
    books.cancelled = await made(4000, -5, at(5), 'Cancelled')
    await post(`/billing/purchases/${books.fast.id}/payments`, { amount: 300, mode: 'Bank transfer' })
    await post(`/billing/purchases/${books.partly.id}/payments`, { amount: 500, mode: 'Bank transfer' })
    await post(`/billing/purchases/${books.cancelled.id}/cancel`)
    const note = await post<{ id: string; status: string }>('/procure/vendor-notes', { kind: 'credit_note', vendorId: bid, purchaseId: books.partly.id, taxable: 300, gstRate: 0, reason: 'Goods taken back' })
    if (note.status !== 'approved') await post(`/procure/vendor-notes/${note.id}/approve`, {})
    // Money paid before a bill: an order paid in advance, for an item with no unit.
    const advance = await post<{ id: string }>('/procure/orders', { vendorId: bid, terms: 'advance', items: lot('Single lot', 1500) })
    await post(`/procure/orders/${advance.id}/pay`, { amount: 1500, mode: 'Bank transfer' })

    // A vendor with a bill dated tomorrow and a cheque dated the day after: recorded, so owed and paid, but not in this month yet.
    const aid = await vendorWithLogin('ahead', { name: `Ahead Traders ${tag}`, phone: `98404${tag.slice(-5)}`, creditDays: 30, creditLimit: 100000 })
    const first = await post<{ id: string }>('/billing/purchases', { vendorId: aid, date: iso(-1), dueDate: at(20), items: lot('Lot', 1000) })
    await post(`/billing/purchases/${first.id}/payments`, { amount: 400, mode: 'Bank transfer' })
    await post('/billing/purchases', { vendorId: aid, date: at(1), dueDate: at(25), items: lot('Next lot', 700) })
    await post('/billing/vendor-payments', { vendorId: aid, amount: 300, mode: 'Cheque', reference: `CHQ${tag}`, paidAt: at(2) })

    // A vendor paid ₹3,000 in one transfer that the company put on three bills: one payment, as a person counts it.
    const tid = await vendorWithLogin('transfers', { name: `Transfer Traders ${tag}`, phone: `98405${tag.slice(-5)}`, creditDays: 30, creditLimit: 100000 })
    const three: { id: string }[] = []
    for (let i = 0; i < 3; i += 1) three.push(await post<{ id: string }>('/billing/purchases', { vendorId: tid, date: iso(-20 + i), dueDate: at(10 + i), items: lot(`Lot ${i}`, 1000) }))
    await post('/billing/vendor-payments', { vendorId: tid, amount: 3000, mode: 'Bank transfer', reference: `UTR${tag}` })
    await post(`/procure/vendors/${tid}/apply-credit`, { billIds: three.map((x) => x.id) })
  })
  test.afterAll(async () => { await admin?.ctx.close() })

  test('the demo vendor’s overview shows the server’s own numbers, whatever they are', async ({ browser }) => {
    const w = await open(browser, 'vendor@demo.local')
    try {
      const d = await overview(w.page)
      await expectFigures(w.page, d)
      await noSideways(w.page)
      await shot(w.page, 'demo-vendor-1440-light')
    } finally { await w.ctx.close() }
  })

  test('a vendor with orders, bills and a claim sees every block, with the server’s numbers, and each block leads to its page', async ({ browser }) => {
    const w = await open(browser, vendorOf.acme.email)
    const { page } = w
    try {
      const d = await overview(page)
      expect(d.money && d.orders && d.stock && d.claims && d.sales, 'the business administrator is sent every block').toBeTruthy()
      await expectFigures(page, d)

      // Made here, so known: 3 bills late, 2 not due; 1 order waiting, 1 request to quote, 1 claim, 1 credit request, 1 message, 1 dispatch without an invoice.
      const m = d.money!
      expect(m.overdue.count).toBe(3)
      expect(m.age.map((a) => a.count)).toEqual([2, 1, 1, 1])
      expect(m.dueSoon.count).toBe(1)
      expect(m.credit.limit).toBe(5_000_000)
      expect(m.payments.length).toBe(8)
      expect(m.paymentsMore, 'eleven payments, eight listed').toBe(true)
      expect(d.attention.map((a) => a.key)).toEqual(['orders', 'credit', 'quotes', 'claims', 'invoices', 'messages'])
      expect(d.others, 'the owner can answer all of it: nothing is left for someone else').toEqual([])
      expect(d.attention.find((a) => a.key === 'orders')?.id).toBe(oWait)
      expect(d.attention.find((a) => a.key === 'invoices')?.id).toBe(oPart)
      expect(d.orders!.transit).toMatchObject({ total: 2, late: 1 })
      await expect(tile(page, 'Overdue')).toContainText('3 bills past the pay-by date')
      await expect(tile(page, 'Open orders')).toContainText('1 waiting for your answer')
      // How long the company takes to pay says what it counts: from the bill's date, over the bills paid in full in the last year.
      await expect(tile(page, 'We take to pay')).toContainText('On average from the bill’s date, over 1 bill paid in full in the last year')
      await expect(card(page, 'Bills by age')).toContainText('counted from each bill’s pay-by date (from the bill’s own date when it has none)')
      // The part paid bill says what is left of what, and that it is overdue as well as part paid (another bill here is part paid too: the row is told by its own figures).
      const part = card(page, 'Latest bills').getByRole('listitem').filter({ hasText: `${rs(150000)} left of ${rs(200000)}` })
      await expect(part).toHaveCount(1)
      await expect(part).toContainText('Overdue')
      await expect(part).toContainText('Partially Paid')
      // What a money total counts is said: the orders with GST, the months as they are.
      await expect(card(page, 'Latest orders')).toContainText('Each order at its total, with GST.')
      await expect(card(page, 'Orders by stage')).toContainText('whole total, with GST')
      await expect(card(page, 'Orders by stage')).toContainText('All received or closed short')
      await expect(card(page, 'Items we order most')).toContainText('By value before GST')
      await expect(card(page, 'Billed and paid, last 6 months').getByRole('img', { name: /Line chart/ })).toBeVisible()
      await expect(card(page, 'On the way to us')).toContainText('Late by 3 days')
      await expect(card(page, 'On the way to us')).toContainText('No invoice recorded')
      await expect(card(page, 'Claims')).toContainText('1 open claim')
      await expect(card(page, 'Sales-through')).toContainText('3')

      // The chart's figures are there as a table on request.
      const chart = card(page, 'Billed and paid, last 6 months')
      await chart.getByRole('button', { name: 'Show as table' }).click()
      await expect(chart.getByRole('table')).toContainText('All six months')
      await expect(chart.getByRole('table')).toContainText(rs(m.months.reduce((a, r) => a + r.billed, 0)))
      await chart.getByRole('button', { name: 'Show chart' }).click()

      // Every block ends in a link to its full page.
      const links: [string, string, string][] = [
        ['Billed and paid, last 6 months', 'All bills', '/portal/bills'], ['Bills by age', 'All bills', '/portal/bills'], ['Next payments due', 'All bills', '/portal/bills'],
        ['Payments received', 'All payments', '/portal/payments'], ['Latest bills', 'All bills', '/portal/bills'], ['Orders by stage', 'All orders', '/portal/orders'],
        ['On the way to us', 'All orders', '/portal/orders'], ['Items we order most', 'All orders', '/portal/orders'], ['Latest orders', 'All orders', '/portal/orders'],
        ['Stock running low', 'All stock', '/portal/stock'], ['Sales-through', 'Sales-through', '/portal/sales-through'], ['Claims', 'All claims', '/portal/claims'],
      ]
      for (const [title, name, to] of links) await expect(card(page, title).getByRole('link', { name })).toHaveAttribute('href', to)
      // The tiles too.
      await expect(tile(page, 'Due to you')).toHaveAttribute('href', '/portal/bills')
      await expect(tile(page, 'Paid this month')).toHaveAttribute('href', '/portal/payments')
      await expect(tile(page, 'Credit you give us')).toHaveAttribute('href', '/portal/credit')
      await expect(tile(page, 'Oldest unpaid bill')).toHaveAttribute('href', `/portal/bills/${late80}`)
      await expect(tile(page, 'Open orders')).toHaveAttribute('href', '/portal/orders')
      // A few of them really open the page (and come back).
      const opens: [string, string, RegExp, string][] = [
        ['Payments received', 'All payments', /\/portal\/payments$/, 'Payments'],
        ['Stock running low', 'All stock', /\/portal\/stock$/, 'Stock'],
        ['Claims', 'All claims', /\/portal\/claims$/, 'Claims'],
        ['Latest orders', 'All orders', /\/portal\/orders$/, 'Purchase orders'],
      ]
      for (const [title, name, url, heading] of opens) {
        await card(page, title).getByRole('link', { name }).click()
        await expect(page).toHaveURL(url)
        await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible()
        await page.goBack()
        await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible()
      }
      await page.getByRole('region', { name: 'Needs your attention' }).getByRole('link').first().click()
      await expect(page).toHaveURL(new RegExp(`/portal/orders/${oWait}$`))
      expect(late35).not.toBe('')
    } finally { await w.ctx.close() }
  })

  test('a long list scrolls inside its card, by keyboard too, and the cards of a row are one height', async ({ browser }) => {
    const w = await open(browser, vendorOf.acme.email)
    const { page } = w
    try {
      await overview(page)
      await expect(card(page, 'Payments received').getByRole('listitem')).toHaveCount(8)
      const list = card(page, 'Payments received').getByRole('region', { name: /latest payments/ })
      const size = await list.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, overflow: getComputedStyle(el).overflowY, tab: (el as HTMLElement).tabIndex }))
      expect(size.scroll, 'eight payments are taller than the card’s list').toBeGreaterThan(size.client)
      expect(size.overflow).toBe('auto')
      expect(size.tab).toBe(0)
      const before = (await card(page, 'Payments received').boundingBox())!.height
      await list.focus()
      await page.keyboard.press('PageDown')
      await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
      expect(Math.abs((await card(page, 'Payments received').boundingBox())!.height - before), 'scrolling does not change the card').toBeLessThan(1)
      // Side by side the cards are one height: no card is taller than its row.
      const due = (await card(page, 'Next payments due').boundingBox())!
      const pays = (await card(page, 'Payments received').boundingBox())!
      const bills = (await card(page, 'Latest bills').boundingBox())!
      expect(Math.abs(due.y - pays.y)).toBeLessThan(2)
      expect(Math.abs(bills.y - pays.y)).toBeLessThan(2)
      expect(Math.abs(due.height - pays.height)).toBeLessThan(2)
      expect(Math.abs(bills.height - pays.height)).toBeLessThan(2)
      const chart = (await card(page, 'Billed and paid, last 6 months').boundingBox())!
      const age = (await card(page, 'Bills by age').boundingBox())!
      expect(Math.abs(chart.y - age.y)).toBeLessThan(2)
      expect(Math.abs(chart.height - age.height)).toBeLessThan(2)
      expect(chart.width, 'the chart is the wide one').toBeGreaterThan(age.width * 1.5)
      // The last row: sales-through and claims side by side, one height.
      const sales = (await card(page, 'Sales-through').boundingBox())!
      const claims = (await card(page, 'Claims').boundingBox())!
      expect(Math.abs(sales.y - claims.y)).toBeLessThan(2)
      expect(Math.abs(sales.height - claims.height)).toBeLessThan(2)
      expect(sales.x + sales.width).toBeLessThan(claims.x)
    } finally { await w.ctx.close() }
  })

  test('at 1440, 768 and 390 wide, in the light and in the dark, nothing runs off the side', async ({ browser }) => {
    const w = await open(browser, vendorOf.acme.email)
    const { page } = w
    try {
      await overview(page)
      let lightBg = ''
      for (const [name, viewport] of [['1440', { width: 1440, height: 900 }], ['768', { width: 768, height: 1024 }], ['390', { width: 390, height: 844 }]] as const) {
        await page.setViewportSize(viewport)
        for (const t of ['light', 'dark'] as const) {
          await theme(page, t)
          await expect(card(page, 'Latest bills')).toBeVisible()
          await noSideways(page)
          const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
          if (t === 'light') lightBg = bg
          else expect(bg, 'the dark theme is applied').not.toBe(lightBg)
          await shot(page, `acme-${name}-${t}`)
        }
      }
      await theme(page, 'light')

      // A phone: one column, the attention strip first, then the figures, then the blocks; the things to press are 44 px tall.
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await expect(card(page, 'Latest bills')).toBeVisible()
      const y = async (l: Locator) => (await l.first().boundingBox())!.y
      const strip = await y(page.getByRole('region', { name: 'Needs your attention' }))
      const due = await y(tile(page, 'Due to you'))
      const chart = await y(card(page, 'Billed and paid, last 6 months'))
      expect(strip).toBeLessThan(due)
      expect(due).toBeLessThan(chart)
      for (const chip of await page.getByRole('region', { name: 'Needs your attention' }).getByRole('link').all()) expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      for (const link of await page.locator('section a', { hasText: /^All / }).all()) expect((await link.boundingBox())!.height, 'a link to a full page').toBeGreaterThanOrEqual(44)
      expect((await card(page, 'Bills by age').boundingBox())!.width, 'one column: the card is the width of the screen').toBeGreaterThan(300)

      // A tablet: the figures are two to a row.
      await page.setViewportSize({ width: 768, height: 1024 })
      await page.reload()
      await expect(tile(page, 'Overdue')).toBeVisible()
      expect(Math.abs((await tile(page, 'Due to you').boundingBox())!.y - (await tile(page, 'Overdue').boundingBox())!.y)).toBeLessThan(2)
      expect((await tile(page, 'Due to you').boundingBox())!.x).toBeLessThan((await tile(page, 'Overdue').boundingBox())!.x)
    } finally { await w.ctx.close() }
  })

  test('each login is sent only the blocks its role may open', async ({ browser }) => {
    // An accountant: money and (to see) orders and reports; nothing of claims.
    const acc = await open(browser, vendorOf.accountant.email)
    try {
      const d = await overview(acc.page)
      expect(d.claims).toBeNull()
      expect(d.money).not.toBeNull()
      await expectFigures(acc.page, d)
      expect(d.attention.map((a) => a.key), 'only what an accountant can answer: the credit request, and messages').toEqual(['credit', 'messages'])
      expect(d.others.map((a) => a.key), 'and what it can see and not answer').toEqual(['orders', 'quotes', 'invoices'])
      await expect(tile(acc.page, 'Open orders')).toContainText('1 waiting for someone who can answer')
      await expect(tile(acc.page, 'Open orders')).not.toContainText('waiting for your answer')
      await expect(card(acc.page, 'Claims')).toHaveCount(0)
      await shot(acc.page, 'accountant-1440-light')
    } finally { await acc.ctx.close() }

    // A login that sees the orders and answers none of them is not told that nothing is waiting, and is told what waits and for whom.
    const vw = await open(browser, vendorOf.viewer.email)
    try {
      const d = await overview(vw.page)
      expect(d.attention).toEqual([])
      expect(d.others.map((a) => [a.key, a.count])).toEqual([['orders', 1], ['quotes', 1], ['invoices', 1]])
      await expectFigures(vw.page, d)
      const strip = vw.page.getByRole('region', { name: 'Needs your attention' })
      await expect(strip).toContainText('Nothing for you to answer.')
      await expect(strip).toContainText('Waiting for someone who can answer: 1 order, 1 request for quotation, 1 dispatch without an invoice.')
      await expect(strip).not.toContainText('Nothing is waiting for you.')
      await expect(tile(vw.page, 'Open orders')).toContainText('1 waiting for someone who can answer')
    } finally { await vw.ctx.close() }

    // Sales: orders, stock and sales-through, and not a rupee of the money.
    const sal = await open(browser, vendorOf.sales.email)
    try {
      const reply = sal.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/portal/vendor/dashboard' && r.ok())
      await sal.page.goto('/portal')
      const text = await (await reply).text()
      const d = (JSON.parse(text) as { data: Dash }).data
      await expect(sal.page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible()
      expect(d.money).toBeNull()
      expect(d.claims).toBeNull()
      for (const word of ['outstanding', 'purchased', 'recentBills', 'payPace', 'dueSoon', 'months', 'credit']) expect(text, `"${word}" is not sent to a login without Money: see`).not.toContain(`"${word}":`)
      expect(d.attention.map((a) => a.key)).toEqual(['orders', 'quotes', 'invoices', 'messages'])
      await expectFigures(sal.page, d)
      await expect(sal.page.getByText('Billed and paid, last 6 months')).toHaveCount(0)
      await expect(card(sal.page, 'Orders by stage')).toBeVisible()
      // No claims for this role: sales-through is alone on the last row, so it takes the whole row.
      const alone = (await card(sal.page, 'Sales-through').boundingBox())!
      // The row above it: the stock (a third), then the latest orders (two thirds), in the order a keyboard reaches them.
      const first = (await card(sal.page, 'Stock running low').boundingBox())!
      const end = (await card(sal.page, 'Latest orders').boundingBox())!
      expect(Math.abs(alone.x - first.x)).toBeLessThan(2)
      expect(Math.abs(alone.x + alone.width - (end.x + end.width))).toBeLessThan(2)
      await shot(sal.page, 'sales-1440-light')
      await sal.page.setViewportSize({ width: 390, height: 844 })
      await sal.page.reload()
      await expect(card(sal.page, 'Orders by stage')).toBeVisible()
      await noSideways(sal.page)
    } finally { await sal.ctx.close() }
  })

  test('the books: what is due to you adds up on the page, a bill is late from the day after its pay-by day, and every count says what it counts', async ({ browser }) => {
    const w = await open(browser, vendorOf.books.email)
    const { page } = w
    try {
      const d = await overview(page)
      const m = d.money!
      await expectFigures(page, d)

      // Made here, so known. A bill due today at 00:30 is not late, at any hour; the one due yesterday is a day late; the part paid one 2 days.
      expect(m.overdue).toEqual({ count: 2, amount: 50000 + 120000 })
      expect(m.age).toEqual([
        { key: 'not_due', count: 13, amount: 12 * 10000 + 70000 },
        { key: 'late_1_30', count: 2, amount: 50000 + 120000 },
        { key: 'late_31_60', count: 0, amount: 0 },
        { key: 'late_over_60', count: 0, amount: 0 },
      ])
      expect(m.dueSoon.count, 'the bill due today and the twelve after it').toBe(13)
      expect(m.outstanding).toBe(500000 + 470000 - 230000 - 30000)
      expect(m.reconcile).toEqual({ opening: 500000, paidBefore: 150000, other: 0 })
      expect(m.credited).toBe(30000)
      expect(m.payPace).toEqual({ days: 1, bills: 1, capped: false })

      // The tiles.
      await expect(tile(page, 'Overdue')).toContainText('2 bills past the pay-by date')
      await expect(tile(page, 'Overdue')).toContainText(`not counting the ${rs(150000)} we paid before a bill`)
      await expect(tile(page, 'Billed this month')).toContainText('with GST')
      await expect(tile(page, 'Paid to you')).toContainText(`${rs(30000)} taken off by credit or debit notes`)
      await expect(tile(page, 'We take to pay')).toContainText('1 day')
      await expect(tile(page, 'We take to pay')).not.toContainText('1 days')
      await expect(tile(page, 'Credit you give us')).toContainText('1 day to pay')
      await expect(tile(page, 'Due to you')).toContainText(rs(710000))

      // Bills by age adds up to Due to you: the open bills, what it brought forward, less what was paid before a bill.
      const age = card(page, 'Bills by age')
      await expect(age).toContainText('from the bill’s own date when it has none')
      const sum = age.locator('dl[aria-label="What is due to you, added up"]')
      await expect(sum).toContainText(`The unpaid bills above${rs(190000 + 170000)}`)
      await expect(sum).toContainText(`Brought forward${rs(500000)}`)
      await expect(sum).toContainText(`− ${rs(150000)}`)
      await expect(sum).toContainText(`Due to you${rs(710000)}`)

      // The bill due today is not overdue and is due today; the twelve after it are there, and the list says it holds the first ten.
      const due = card(page, 'Next payments due')
      await expect(due.getByRole('listitem').first()).toContainText(books.today.number)
      await expect(due.getByRole('listitem').first()).toContainText('today')
      await expect(due).toContainText('The first 10 of 13; the rest are on the Bills page.')

      // The latest bills: what is left of what, the cancelled one struck through, Overdue beside the status.
      const latest = card(page, 'Latest bills')
      const row = (b: { number: string }) => latest.getByRole('listitem').filter({ hasText: b.number })
      await expect(row(books.today)).toContainText(rs(70000))
      await expect(row(books.today)).toContainText('Unpaid')
      await expect(row(books.today)).not.toContainText('Overdue')
      await expect(row(books.yest)).toContainText('Overdue')
      await expect(row(books.yest)).toContainText('Unpaid')
      await expect(row(books.partly)).toContainText(`${rs(120000)} left of ${rs(200000)}`)
      await expect(row(books.partly)).toContainText('Overdue')
      await expect(row(books.partly)).toContainText('Partially Paid')
      await expect(row(books.fast)).toContainText(rs(30000))
      await expect(row(books.fast)).toContainText('Paid')
      await expect(row(books.cancelled)).toContainText('Cancelled')
      await expect(row(books.cancelled).locator('.line-through')).toContainText(rs(400000))
      await expect(latest.locator('.line-through')).toHaveCount(1)

      // An item with no unit is counted in units, and one is "1 unit".
      await expect(card(page, 'Items we order most')).toContainText('1 unit on 1 order')

      // The chart: months in full on the axis, the running month said so in the table and under the chart.
      const cur = d.today.slice(0, 7)
      const chart = card(page, 'Billed and paid, last 6 months')
      await expect(chart.getByRole('img', { name: /Line chart/ })).toContainText(monthShort(cur))
      await expect(chart).toContainText(`${monthLong(cur)} is not over: it counts up to today.`)
      await expect(chart).toContainText('with GST')
      await chart.getByRole('button', { name: 'Show as table' }).click()
      const rows = chart.getByRole('table').getByRole('row')
      await expect(rows.filter({ hasText: `${monthLong(cur)} (so far)` })).toHaveCount(1)
      await expect(chart.getByRole('table')).toContainText('All six months (the last one so far)')
      await expect(chart.getByRole('table')).toContainText(monthLong(m.months[0].month))
      await chart.getByRole('button', { name: 'Show chart' }).click()
      await shot(page, 'books-1440-light')

      // The same on a phone: the axis names do not run off the side and the notes are there.
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await expect(chart.getByRole('img', { name: /Line chart/ })).toBeVisible()
      await noSideways(page)
      // The six months' names (a month over its year) stand side by side without touching, all inside the card.
      const names = await chart.getByRole('img', { name: /Line chart/ }).locator('text', { hasText: /\d{4}$/ }).all()
      expect(names, 'one name for each of the six months').toHaveLength(6)
      const boxes = (await Promise.all(names.map((n) => n.boundingBox()))).map((b) => b!).sort((a, b) => a.x - b.x)
      for (let i = 1; i < boxes.length; i += 1) expect(boxes[i].x, `the names of months ${i} and ${i + 1} touch`).toBeGreaterThan(boxes[i - 1].x + boxes[i - 1].width + 2)
      const inside = (await chart.boundingBox())!
      expect(boxes[5].x + boxes[5].width, 'the last name is inside the card').toBeLessThanOrEqual(inside.x + inside.width)
      await shot(page, 'books-390-light')
    } finally { await w.ctx.close() }
  })

  test('dated ahead: recorded and owed, not in this month yet; and one transfer across three bills is one payment', async ({ browser }) => {
    const a = await open(browser, vendorOf.ahead.email)
    try {
      const d = await overview(a.page)
      const m = d.money!
      await expectFigures(a.page, d)
      // Owed counts what is recorded: 1,000 + 700 - 400 - 300. This month counts what is dated by now.
      expect(m.outstanding).toBe(100000)
      expect(m.paid).toBe(70000)
      expect(m.ahead.bills).toMatchObject({ count: 1, amount: 70000 })
      expect(m.ahead.payments).toMatchObject({ count: 1, amount: 30000 })
      expect(m.payments.map((p) => p.bills)).toEqual([1])
      await expect(tile(a.page, 'Due to you')).toContainText(rs(100000))
      await expect(tile(a.page, 'Paid this month')).toContainText(rs(40000))
      await expect(tile(a.page, 'Paid this month')).toContainText('1 payment')
      await expect(card(a.page, 'Billed and paid, last 6 months')).toContainText(`1 bill worth ${rs(70000)} dated ${dateText(m.ahead.bills.from!)} or later is not in these months yet; it is already in what we owe you.`)
      await expect(card(a.page, 'Payments received')).toContainText(`1 payment of ${rs(30000)} dated ${dateText(m.ahead.payments.from!)} or later is not listed yet, but is already taken off what we owe you.`)
      await expect(card(a.page, 'Payments received').getByRole('listitem')).toHaveCount(1)
    } finally { await a.ctx.close() }

    const t = await open(browser, vendorOf.transfers.email)
    try {
      const d = await overview(t.page)
      const m = d.money!
      await expectFigures(t.page, d)
      expect(m.paid).toBe(300000)
      expect(m.paidThisMonth).toEqual({ amount: 300000, count: 1 })
      expect(m.payments).toHaveLength(1)
      expect(m.payments[0].bills).toBe(3)
      await expect(tile(t.page, 'Paid this month')).toContainText('1 payment')
      await expect(tile(t.page, 'Paid this month')).not.toContainText('3 payments')
      const list = card(t.page, 'Payments received').getByRole('listitem')
      await expect(list).toHaveCount(1)
      await expect(list).toContainText(rs(300000))
      await expect(list).toContainText('3 bills')
      await expect(list).toContainText(`UTR${tag}`)
    } finally { await t.ctx.close() }
  })

  test('a brand-new vendor gets honest empty blocks, and a failed load says so and can be tried again', async ({ browser }) => {
    const w = await open(browser, vendorOf.fresh.email)
    const { page } = w
    try {
      const d = await overview(page)
      await expectFigures(page, d)
      await expect(page.getByRole('region', { name: 'Needs your attention' })).toContainText('Nothing is waiting for you.')
      await expect(card(page, 'Billed and paid, last 6 months')).toContainText('Nothing billed or paid in the last 6 months yet.')
      await expect(card(page, 'Bills by age')).toContainText('No unpaid bills')
      await expect(card(page, 'Next payments due')).toContainText('No bill falls due in the next 14 days.')
      await expect(card(page, 'Payments received')).toContainText('No payment recorded yet.')
      await expect(card(page, 'Latest bills')).toContainText('No bills yet')
      await expect(card(page, 'Orders by stage')).toContainText('No orders yet')
      await expect(card(page, 'On the way to us')).toContainText('Nothing is on the way')
      await expect(card(page, 'Claims')).toContainText('No open claims')
      await expect(card(page, 'Sales-through')).toContainText('No unit of yours has been sent on')
      await expect(tile(page, 'Due to you')).toContainText(rs(0))
      await expect(tile(page, 'Oldest unpaid bill')).toContainText('None')
      await expect(tile(page, 'We take to pay')).toHaveCount(0)
      await shot(page, 'fresh-1440-light')

      // While the figures come, the page shows its layout as grey blocks; when they fail it says so and Try again gets them.
      await page.route('**/api/v1/portal/vendor/dashboard', async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.abort() })
      await page.reload()
      await expect(page.getByLabel('Loading your overview')).toBeVisible()
      await shot(page, 'fresh-loading')
      await expect(page.getByRole('alert')).toContainText('Could not load this data')
      await page.unroute('**/api/v1/portal/vendor/dashboard')
      await page.getByRole('button', { name: 'Try again' }).click()
      await expect(page.getByRole('region', { name: 'Needs your attention' })).toBeVisible()
      await expect(card(page, 'Latest bills')).toBeVisible()
    } finally { await w.ctx.close() }
  })
})
