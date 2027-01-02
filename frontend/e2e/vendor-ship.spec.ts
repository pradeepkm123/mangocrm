import { test, expect, PASSWORD, signIn } from './fixtures'
import type { Browser, Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * The owner's story, the vendor's sale and the courier (docs/VENDOR_SCM_PLAN.md, "The vendor's sale to the company"): the company buys
 * from Ram of "RamCO Dealer Pvt Ltd" (made here through the real screen, never in the demo data). The vendor approves the order,
 * makes its invoice and dispatches 1,000 units with their 1,000 serial numbers (read from a file) by courier, and updates the courier's
 * steps; the company sees the same timeline ("updated by the vendor, <time>"), is told on each step, records steps itself, and the goods
 * received record that the company received them. Then the company sells the vendor's units to a distributor, a dealer and a customer,
 * and every screen of the vendor's portal is read for any trace of them. Nobody else sees the vendor's invoice or courier.
 * It signs in five times (admin, the vendor, distributor, dealer, technician): well under the limit of 30 sign-ins per 15 minutes.
 */

const SHOTS = process.env.VSHIP_SHOTS || ''
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true })
}

async function person(browser: Browser, email: string) {
  // The first sign-in after the server starts can be slow: one more try in a fresh browser before giving up.
  for (let attempt = 1; ; attempt++) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
    const page = await ctx.newPage()
    const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 60_000 })
    try {
      await signIn(page, email)
      const auth = { authorization: (await authed).headers().authorization }
      return { ctx, page, auth }
    } catch (e) {
      authed.catch(() => null)
      await ctx.close()
      if (attempt >= 2) throw e
    }
  }
}
type Who = Awaited<ReturnType<typeof person>>

const stamp = Date.now()
const RAM = { name: `Ram ${stamp}`, company: 'RamCO Dealer Pvt Ltd' }
const RAM_EMAIL = `ram.${stamp}@example.com`
const UNITS = 1000
const SERIAL = (n: number) => `RC${String(stamp).slice(-5)}-${String(n).padStart(5, '0')}`
const INVOICE_NO = `RC/26-27/${String(stamp).slice(-4)}`
const TRACKING = `BD${String(stamp).slice(-8)}`

let admin: Who
let ram: Who
let dist: Who
let dealer: Who
let ramId = ''
let orderId = ''
let orderNo = ''
let productId = ''
let shipmentId = ''
/** What the company sold the vendor's units for, and to whom: never on any screen of the vendor. */
const sold = { words: [] as string[], prices: [] as string[] }

const api = async <T,>(who: Who, method: 'get' | 'post', url: string, data?: unknown): Promise<T> => {
  const res = await who.page.request[method](url, { headers: who.auth, data })
  if (!res.ok()) throw new Error(`${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`)
  return (await res.json()).data as T
}
const body = (page: Page) => page.locator('body').innerText()
const courierOf = (page: Pick<Page, 'getByLabel'>) => page.getByLabel('Courier', { exact: true })

test.describe('The vendor invoices, dispatches by courier, and never learns whom the company sells to', () => {
  test.describe.configure({ mode: 'serial' })
  test.use({ actionTimeout: 15_000 })

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000)
    admin = await person(browser, 'admin@demo.local')
  })
  test.afterAll(async () => {
    for (const w of [admin, ram, dist, dealer]) await w?.ctx.close()
  })

  test('Ram of RamCO is added through the screen, gets a portal login, and the company orders 1,200 units on credit', async ({ browser }) => {
    test.setTimeout(120_000)
    const { page } = admin
    await page.goto('/billing?tab=vendors&add=1')
    const form = page.getByRole('dialog', { name: 'New vendor' })
    await form.getByLabel('Name', { exact: true }).fill(RAM.name)
    await form.getByLabel('Company').fill(RAM.company)
    await form.getByLabel('Phone', { exact: true }).fill('9840077001')
    await form.getByLabel('Credit days').fill('30')
    const made = page.waitForResponse((r) => r.url().endsWith('/api/v1/billing/vendors') && r.request().method() === 'POST')
    await form.getByRole('button', { name: 'Save vendor' }).click()
    ramId = (await (await made).json()).data.id
    const login = await api<{ devInviteLink: string }>(admin, 'post', `/api/v1/partners/vendor/${ramId}/logins`, { name: 'Ram at RamCO', email: RAM_EMAIL })
    const token = new URL(login.devInviteLink).searchParams.get('token')
    // In a browser of its own: accepting an invitation signs that login in, which must not replace the admin's session.
    const fresh = await browser.newContext()
    const accepted = await fresh.request.post('/api/v1/auth/accept-invite', { data: { token, password: PASSWORD } })
    expect(accepted.ok()).toBeTruthy()
    await fresh.close()

    // 1,200 units: 1,000 go in the first dispatch. ₹100 a unit with 18% GST: ₹1,41,600, within the default limit of ₹5,00,000.
    // The company's own name for the goods, never the vendor's: a product called after the vendor is on the stock, report and catalogue pages of
    // every buyer it is sold to, whatever the system does, and vendor-story.spec.ts (another story on the same demo company when the two are run
    // on one stack) reads those pages for the vendor's name and asks the company to have no such product.
    const product = await api<{ id: string }>(admin, 'post', '/api/v1/products', { name: `Dome Camera ${stamp}`, price: 4987, purchasePrice: 100, gstRate: 18, trackStock: true, openingStock: 0 })
    productId = product.id
    const po = await api<{ id: string; number: string }>(admin, 'post', '/api/v1/procure/orders', { vendorId: ramId, terms: 'credit', creditDays: 30, items: [{ productId, qty: 1200, unitPrice: 100, gstRate: 18 }] })
    orderId = po.id
    orderNo = po.number
    ram = await person(browser, RAM_EMAIL)
  })

  test('the vendor approves the order and the company is told at once', async () => {
    const { page } = ram
    await page.goto(`/portal/orders/${orderId}`)
    await expect(page.getByRole('heading', { name: orderNo })).toBeVisible()
    await shot(page, '01-vendor-new-order')
    await page.getByRole('button', { name: 'Approve order' }).click()
    await expect(page.getByText(`You approved ${orderNo}`)).toBeVisible()
    await admin.page.goto('/dashboard')
    await admin.page.getByRole('button', { name: /^Notifications/ }).click()
    await expect(admin.page.getByRole('menu')).toContainText(`approved ${orderNo}`)
    await admin.page.keyboard.press('Escape')
  })

  test('1,000 serial numbers read from a file, the invoice and the courier: one form, fast, and the amounts come from the order', async () => {
    test.setTimeout(120_000)
    const { page } = ram
    await page.getByRole('button', { name: 'Mark dispatched' }).click()
    await page.getByLabel('Transport or courier').fill('Blue Dart')
    await page.getByLabel('Tracking or LR no. (optional)').fill(TRACKING)
    const csv = ['Serial', ...Array.from({ length: UNITS }, (_, i) => SERIAL(i + 1))].join('\n')
    // The whole list from a file: 1,000 serial numbers counted, and the quantity follows.
    const t0 = Date.now()
    await page.locator('input[type=file][accept*=csv]').setInputFiles({ name: 'serials.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
    await expect(page.getByText(`Serial numbers (${UNITS} of ${UNITS})`)).toBeVisible()
    const took = Date.now() - t0
    console.log(`read ${UNITS} serials from a file: ${took} ms`)
    expect(took).toBeLessThan(5000)
    // The page stays responsive with them in the box.
    const t1 = Date.now()
    await page.getByLabel('Invoice no.').fill(INVOICE_NO)
    console.log(`typing after ${UNITS} serials: ${Date.now() - t1} ms`)
    // How the order says it is paid, and what the items come to at its prices.
    await expect(page.getByText('This order is paid:')).toContainText('On credit: 30 days after the bill')
    await expect(page.getByText(/At the order's prices these items come to/)).toContainText('₹1,18,000.00')
    await page.getByRole('button', { name: 'Use this amount' }).click()
    await expect(page.getByLabel('Amount with GST (₹)')).toHaveValue('118000')
    await page.locator('input[type=file][accept*=pdf]').setInputFiles({ name: 'RC-INV.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% the vendor invoice\n') })
    await expect(page.getByText('RC-INV.pdf')).toBeVisible()
    await shot(page, '02-vendor-dispatch-form')
    const saved = page.waitForResponse((r) => r.url().includes(`/portal/vendor/orders/${orderId}/dispatch`) && r.request().method() === 'POST')
    const t2 = Date.now()
    await page.getByRole('button', { name: 'Save dispatch' }).click()
    expect((await saved).status()).toBe(200)
    await expect(page.getByText(`${orderNo} marked dispatched`)).toBeVisible()
    console.log(`saving the dispatch of ${UNITS} serials and the invoice: ${Date.now() - t2} ms`)
    expect(Date.now() - t2).toBeLessThan(15_000)
    const dispatches = page.locator('section', { has: page.getByRole('heading', { name: 'Dispatches', exact: true }) })
    await expect(dispatches).toContainText('Blue Dart')
    await expect(dispatches).toContainText(`Invoice ${INVOICE_NO}`)
    await expect(dispatches).toContainText('On credit: 30 days after the bill')
    await dispatches.getByRole('button', { name: `Show ${UNITS} serials` }).click()
    await expect(dispatches).toContainText(SERIAL(UNITS))
    // A thousand serials scroll inside their own box: the invoice and the courier stay on the screen.
    const box = dispatches.getByLabel('Serial numbers', { exact: true })
    expect((await box.boundingBox())!.height).toBeLessThan(260)
    await shot(page, '03-vendor-dispatched')
  })

  test('the vendor follows the courier: a timeline it updates, a plain link to the courier\'s page, and it says whose word it is', async () => {
    const { page } = ram
    const courier = courierOf(page)
    await expect(courier).toContainText('Dispatched')
    await expect(courier).toContainText('MangoFlo does not track the parcel')
    await expect(courier.getByRole('link', { name: /Blue Dart/ })).toHaveAttribute('href', /^https:\/\/www\.bluedart\.com\//)
    await expect(courier.getByRole('button', { name: `Copy tracking number ${TRACKING}` })).toBeVisible()
    await courier.getByLabel('Record the next step').selectOption({ label: 'Picked up by the courier' })
    await courier.getByLabel('Note (optional)').fill('Picked up at the Chennai depot')
    await courier.getByRole('button', { name: 'Save step' }).click()
    await expect(page.getByText('Courier updated')).toBeVisible()
    await expect(courier.getByRole('list', { name: 'Courier steps' })).toContainText('Picked up by the courier')
    await expect(courier).toContainText('Updated by Ram at RamCO')
    // Never "Received": that is the company's to record.
    await expect(courier.getByLabel('Record the next step').locator('option')).toHaveText(['In transit', 'Out for delivery', 'Delivered'])
    await shot(page, '04-vendor-courier')
    const order = await api<{ shipments: { id: string }[] }>(ram, 'get', `/api/v1/portal/vendor/orders/${orderId}`)
    shipmentId = order.shipments[0].id
  })

  test('the company sees the same timeline with the vendor\'s word and time, is told, records a step itself, and the vendor is told', async () => {
    const { page } = admin
    await page.goto(`/billing?tab=buying&po=${orderId}`)
    const dialog = page.getByRole('dialog', { name: new RegExp(orderNo) })
    const track = courierOf(dialog)
    await expect(track).toContainText('Picked up by the courier')
    await expect(track).toContainText('Updated by the vendor')
    await expect(track).toContainText('Not read from the courier')
    await expect(track.getByRole('link', { name: /Blue Dart/ })).toBeVisible()
    await expect(dialog).toContainText(`Invoice ${INVOICE_NO}`)
    await expect(dialog).toContainText('On credit: 30 days after the bill')
    // The order's journey has the step, and the bell says it (with the order window shut: it is a modal one).
    expect(await dialog.innerText()).toContain('Picked up by the courier: Blue Dart')
    await shot(page, '05-company-courier')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await page.getByRole('button', { name: /^Notifications/ }).click()
    await expect(page.getByRole('menu')).toContainText(`${orderNo}: Picked up by the courier`)
    await shot(page, '05b-company-bell')
    await page.keyboard.press('Escape')
    await page.goto(`/billing?tab=buying&po=${orderId}`)
    // The company rings the courier and records what it heard.
    await track.getByLabel('Record the next step').selectOption({ label: 'Out for delivery' })
    await track.getByLabel('Note (optional)').fill('Rang the courier: out for delivery today')
    await track.getByRole('button', { name: 'Save step' }).click()
    await expect(page.getByText('Courier updated: the vendor is told')).toBeVisible()
    await expect(track.getByRole('list', { name: 'Courier steps' })).toContainText('Out for delivery')

    const v = ram.page
    await v.reload()
    const courier = courierOf(v)
    await expect(courier).toContainText('Out for delivery')
    await expect(courier).toContainText('the company') // whose word it was: not which person
    await expect(courier).not.toContainText('Admin')
    await v.getByRole('button', { name: /^Notifications/ }).click()
    await expect(v.getByRole('menu')).toContainText(`${orderNo}: Out for delivery`)
    await v.keyboard.press('Escape')
    await shot(v, '06-vendor-sees-company-step')
    // The vendor says delivered.
    await courier.getByLabel('Record the next step').selectOption({ label: 'Delivered' })
    await courier.getByRole('button', { name: 'Save step' }).click()
    await expect(courier.getByRole('list', { name: 'Courier steps' })).toContainText('Delivered')
  })

  test('the company records that it received the goods; the vendor is told and can change nothing after', async () => {
    test.setTimeout(120_000)
    const { page } = admin
    await page.reload()
    const track = courierOf(page.getByRole('dialog', { name: new RegExp(orderNo) }))
    await expect(track).toContainText('Delivered')
    await expect(track).toContainText('Updated by the vendor')
    await track.getByLabel('Record the next step').selectOption({ label: 'Received by the company' })
    await track.getByLabel('Note (optional)').fill('Counted at the warehouse')
    await track.getByRole('button', { name: 'Save step' }).click()
    await expect(track.getByRole('list', { name: 'Courier steps' })).toContainText('Received by the company')
    // The goods received against that dispatch (1,000 serials) leave the timeline as it is.
    const order = await api<{ items: { id: string }[] }>(admin, 'get', `/api/v1/procure/orders/${orderId}`)
    const serials = Array.from({ length: UNITS }, (_, i) => SERIAL(i + 1))
    const t0 = Date.now()
    await api(admin, 'post', `/api/v1/procure/orders/${orderId}/receive`, { shipmentId, items: [{ lineId: order.items[0].id, qty: UNITS, serials }] })
    console.log(`receiving ${UNITS} serials: ${Date.now() - t0} ms`)
    const v = ram.page
    await v.reload()
    const courier = courierOf(v)
    await expect(courier).toContainText('Received by the company')
    await expect(courier.getByLabel('Record the next step')).toHaveCount(0)
    await expect(v.getByRole('button', { name: /^Notifications/ })).toBeVisible()
    await shot(v, '07-vendor-received')
  })

  test('nobody else can open the vendor\'s order, invoice or courier: another partner, or staff without buying rights', async ({ browser }) => {
    test.setTimeout(120_000)
    dist = await person(browser, 'distributor@demo.local')
    dealer = await person(browser, 'dealer@demo.local')
    const tech = await person(browser, 'tech@demo.local')
    try {
      for (const w of [dist, dealer]) {
        const res = await w.page.request.get(`/api/v1/portal/vendor/orders/${orderId}`, { headers: w.auth })
        expect(res.status()).toBe(403)
        await w.page.goto(`/portal/orders/${orderId}`)
        await w.page.waitForLoadState('networkidle')
        const text = await body(w.page)
        for (const t of [INVOICE_NO, TRACKING, 'Blue Dart', orderNo]) expect(text).not.toContain(t)
      }
      expect((await tech.page.request.get(`/api/v1/procure/orders/${orderId}`, { headers: tech.auth })).status()).toBe(403)
      expect((await tech.page.request.get(`/api/v1/procure/orders/${orderId}/journey`, { headers: tech.auth })).status()).toBe(403)
      // The serial search for the warranty desk names the vendor, not how the parcel travelled.
      const found = await tech.page.request.get(`/api/v1/partners/serials/${SERIAL(1)}`, { headers: tech.auth })
      if (found.ok()) expect(JSON.stringify(await found.json())).not.toMatch(new RegExp(`Blue Dart|${TRACKING}|${INVOICE_NO}`))
      await tech.page.goto(`/billing?tab=buying&po=${orderId}`)
      await tech.page.waitForLoadState('networkidle')
      const text = await body(tech.page)
      for (const t of [INVOICE_NO, TRACKING, 'Blue Dart']) expect(text).not.toContain(t)
      await shot(tech.page, '08-staff-without-buying')
    } finally {
      await tech.ctx.close()
    }
  })

  test('the company sells the units to a distributor, a dealer and a customer; each buyer sees only its own invoice', async () => {
    test.setTimeout(120_000)
    const me = async (w: Who) => (await api<{ partner: { id: string; name: string } }>(w, 'get', '/api/v1/portal/me')).partner
    const [distributor, shop] = [await me(dist), await me(dealer)]
    const sale = async (partnerId: string, serials: string[]) => {
      const t = await api<{ id: string; number: string }>(admin, 'post', '/api/v1/partners/transfers', { buyerId: partnerId, lines: [{ productId, qty: serials.length, rate: 4987, serials }] })
      await api(admin, 'post', `/api/v1/partners/transfers/${t.id}/dispatch`, { courier: 'Road transport' })
      return t
    }
    const toDist = await sale(distributor.id, [SERIAL(1), SERIAL(2)])
    const toDealer = await sale(shop.id, [SERIAL(3), SERIAL(4)])
    await api(dealer, 'post', `/api/v1/portal/trade/transfers/${toDealer.id}/receive`, {})
    const end = { name: `Meenakshi Sundaram ${stamp}`, phone: '9840079005', email: `meenakshi.${stamp}@sundaram.example`, address: '22 Lake View Lane, Coimbatore' }
    const retail = await api<{ number: string }>(dealer, 'post', '/api/v1/portal/trade/retail', { customer: end, lines: [{ productId, qty: 1, rate: 5999, serials: [SERIAL(3)] }] })
    const buyer = await api<{ id: string }>(admin, 'post', '/api/v1/customers', { name: `Lakshmi Traders ${stamp}`, phone: '9840079006', email: `lakshmi.${stamp}@traders.example`, address: '9 Temple Road, Salem' })
    const direct = await api<{ number: string }>(admin, 'post', '/api/v1/billing/docs', { type: 'invoice', customerId: buyer.id, items: [{ name: 'Dome Camera', qty: 1, unitPrice: 4987, gstRate: 18, description: `Serial no: ${SERIAL(5)}` }] })
    sold.words = [distributor.name, shop.name, end.name, end.phone, end.email, 'Meenakshi', 'Lakshmi Traders', '9840079006', 'lakshmi.', 'Lake View Lane', 'Temple Road', toDist.number, toDealer.number, retail.number, direct.number]
    sold.prices = ['₹4,987', '4,987.00', '5,884.66', '₹5,999', '5,999.00']
    for (const w of sold.words) expect(w.length, w).toBeGreaterThan(5)

    // Each buyer's own account shows its own invoice and not the others'.
    const mine = async (w: Who) => {
      const bills = await api<{ items?: { number: string }[] } | { number: string }[]>(w, 'get', '/api/v1/portal/trade/bills')
      return (Array.isArray(bills) ? bills : bills.items || []).map((b) => b.number)
    }
    const fromDist = await mine(dist)
    expect(fromDist).toContain(toDist.number)
    for (const n of [toDealer.number, retail.number, direct.number]) expect(fromDist).not.toContain(n)
    const fromDealer = await mine(dealer)
    expect(fromDealer).toContain(toDealer.number)
    for (const n of [toDist.number, retail.number, direct.number]) expect(fromDealer).not.toContain(n)
    // And on screen: what each one bought from the company is on its Buying page, and nobody else's invoice.
    for (const [w, own, others] of [[dist, toDist.number, [toDealer.number, retail.number, direct.number]], [dealer, toDealer.number, [toDist.number, retail.number, direct.number]]] as const) {
      await w.page.goto('/portal/buying')
      await w.page.waitForLoadState('networkidle')
      await expect(w.page.locator('body')).toContainText(own)
      for (const n of others) await expect(w.page.locator('body')).not.toContainText(n)
    }
    await dist.page.goto('/portal/buying')
    await expect(dist.page.locator('body')).toContainText(toDist.number)
    await shot(dist.page, '09-distributor-own-invoice')
  })

  test('every screen of the vendor\'s portal, read after the sales: no buyer, no phone, no invoice of the company, no sale price', async () => {
    test.setTimeout(180_000)
    const { page } = ram
    const pages = ['/portal', '/portal/orders', `/portal/orders/${orderId}`, '/portal/bills', '/portal/payments', '/portal/statement', '/portal/credit', '/portal/claims', '/portal/sales-through', '/portal/requests', '/portal/messages', '/portal/team', '/portal/profile', '/portal/account']
    const found: string[] = []
    for (const p of pages) {
      await page.goto(p)
      await page.waitForLoadState('networkidle')
      const text = (await body(page)).toLowerCase()
      for (const t of [...sold.words, ...sold.prices]) if (text.includes(t.toLowerCase())) found.push(`${p} shows “${t}”`)
      if (p === '/portal/sales-through') await shot(page, '10-vendor-sales-through')
      if (p === `/portal/orders/${orderId}`) await shot(page, '11-vendor-order-after-sales')
    }
    expect(found).toEqual([])
    // What it may see of the sales: its own serials, and where they are.
    await page.goto('/portal/sales-through')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('body')).toContainText(SERIAL(1))
    // Every JSON answer behind the screens, scanned for the same.
    const answers: string[] = []
    for (const p of ['summary', 'orders', `orders/${orderId}`, 'bills', 'payments', 'statement', 'credit', 'claims', 'sales-through', 'profile']) {
      const res = await page.request.get(`/api/v1/portal/vendor/${p}`, { headers: ram.auth })
      answers.push(await res.text())
    }
    const all = answers.join('\n').toLowerCase()
    for (const t of [...sold.words, ...sold.prices]) expect(all, t).not.toContain(t.toLowerCase())
  })
})
