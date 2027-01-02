import { test, expect, PASSWORD, signIn } from './fixtures'
import { request } from '@playwright/test'
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * The owner's story, first part (docs/VENDOR_SCM_PLAN.md, phase 1): the Super Admin has many vendors and picks one, "Ram" of
 * "RamCO Dealer Pvt Ltd" (made here through the real screens, not in the demo data), and raises a purchase order to it from one
 * screen: the lines, how it is paid (on credit with the days, or in full), a note. The vendor sees it in its partner portal and
 * APPROVES it (or declines it with a reason). The Super Admin is told at once: a live toast, the bell, the order's list row and its
 * journey; a login that may not see purchasing is not told. An order is answered once, cannot be approved after the company
 * cancelled it, and its price and terms cannot be changed by the vendor. The vendor sees only its own orders.
 * Three sign-ins (the Super Admin, the vendor, and Sales for the "not told" check): well under the limit of 30 per 15 minutes.
 */

const SHOTS = process.env.VPO_SHOTS || ''
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

const stamp = Date.now()
const RAM = { name: 'Ram', company: 'RamCO Dealer Pvt Ltd' }
const RAM_EMAIL = `ram.${stamp}@example.com`
const CAM = `Bullet Camera ${stamp}`
const NVR = `NVR 8 Channel ${stamp}`
const NOTE = 'Please send with two invoice copies'

/** Browser problems of every page: console errors, uncaught exceptions, server errors (a refused answer, a 4xx, is expected). */
const problems: string[] = []

async function person(browser: Browser, email: string) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  // The month-end backup reminder opens a dialog over an admin's page in the first days of a month: "Remind me later".
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  const page = await ctx.newPage()
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) problems.push(`console: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) problems.push(`http ${r.status()} ${r.url()}`) })
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, email)
  const auth = { authorization: (await authed).headers().authorization }
  return { ctx, page, auth }
}

type Who = Awaited<ReturnType<typeof person>>
let admin: Who
let ram: Who
let sales: Who | null = null
let ramId = ''
let otherVendorId = ''
let vendorCtx: BrowserContext | null = null

type Made = { id: string; number: string }
const orders: Record<'credit' | 'full' | 'race' | 'other', Made> = {
  credit: { id: '', number: '' }, full: { id: '', number: '' }, race: { id: '', number: '' }, other: { id: '', number: '' },
}

/** One line with its price in rupees (before GST; 18% is the default). */
async function addLine(dialog: Locator, name: string, qty: string, price: string) {
  await dialog.getByLabel('Search product by name, SKU or HSN, or scan a barcode').fill(name)
  await dialog.getByLabel('Quantity to add').fill(qty)
  await dialog.getByLabel('Quantity to add').press('Enter')
  await dialog.getByLabel(`Price of ${name}`).fill(price)
}

/** A purchase order to Ram from the vendor's own page's button: the form opens with Ram chosen. */
async function newOrderFromVendorPage(page: Page) {
  await page.goto(`/billing?tab=vendors&vendor=${ramId}`)
  await page.getByRole('button', { name: 'Purchase order', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New purchase order' })
  await expect(dialog.getByLabel('Vendor', { exact: true })).toHaveValue(ramId)
  return dialog
}

/** Sends the open order form and returns what was made. */
async function send(page: Page, dialog: Locator): Promise<Made> {
  const made = page.waitForResponse((r) => r.url().endsWith('/api/v1/procure/orders') && r.request().method() === 'POST')
  await dialog.getByRole('button', { name: 'Send to vendor' }).click()
  const res = await made
  expect(res.status()).toBe(201)
  const o = (await res.json()).data
  return { id: o.id, number: o.number }
}

const list = (page: Page) => page.getByRole('list', { name: 'Purchase orders' })
const row = (page: Page, n: Made) => list(page).locator('li', { hasText: n.number })
const bell = (page: Page) => page.getByRole('button', { name: /^Notifications/ })

test.describe('A purchase order to one vendor among many: the vendor approves it and the Super Admin knows', () => {
  test.describe.configure({ mode: 'serial', timeout: 120_000 })
  test.use({ actionTimeout: 15_000 })

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000)
    admin = await person(browser, 'admin@demo.local')
  })
  test.afterAll(async () => {
    await admin?.ctx.close()
    await vendorCtx?.close()
    await sales?.ctx.close()
    expect(problems, problems.join('\n')).toEqual([])
  })

  test('Ram of RamCO Dealer Pvt Ltd is added through the form, among other vendors, with a portal login', async () => {
    const { page, auth } = admin
    await page.goto('/billing?tab=vendors&add=1')
    const form = page.getByRole('dialog', { name: 'New vendor' })
    await form.getByLabel('Name', { exact: true }).fill(RAM.name)
    await form.getByLabel('Company').fill(RAM.company)
    await form.getByLabel('Contact person').fill('Ram')
    await form.getByLabel('Phone', { exact: true }).fill('9840077101')
    await form.getByLabel('Email').fill(RAM_EMAIL)
    await form.getByLabel('Credit days').fill('30')
    const made = page.waitForResponse((r) => r.url().endsWith('/api/v1/billing/vendors') && r.request().method() === 'POST')
    await form.getByRole('button', { name: 'Save vendor' }).click()
    ramId = (await (await made).json()).data.id
    // Other vendors: another contact also called Ram (another company), and one more.
    otherVendorId = (await (await page.request.post('/api/v1/billing/vendors', { headers: auth, data: { name: 'Ram', company: 'Ram Electricals', phone: '9840077102' } })).json()).data.id
    await page.request.post('/api/v1/billing/vendors', { headers: auth, data: { name: `Chennai Electronics ${stamp}`, phone: '9840077103' } })
    for (const [name, price, purchasePrice] of [[CAM, 2500, 1000], [NVR, 9000, 5000]] as const) {
      await page.request.post('/api/v1/products', { headers: auth, data: { name, price, purchasePrice, gstRate: 18, trackStock: true, openingStock: 0 } })
    }
    // Its portal login, accepted with the demo password through the invitation link the API returns in development.
    const login = await (await page.request.post(`/api/v1/partners/vendor/${ramId}/logins`, { headers: auth, data: { name: 'Ram at RamCO', email: RAM_EMAIL } })).json()
    const token = new URL(login.data.devInviteLink).searchParams.get('token')
    // Accepted from a request context of its own: in the Super Admin's browser it would replace the Super Admin's session cookie.
    const anon = await request.newContext({ baseURL: process.env.BASE_URL || 'http://localhost:5173' })
    expect((await anon.post('/api/v1/auth/accept-invite', { data: { token, password: PASSWORD } })).ok()).toBeTruthy()
    await anon.dispose()

    // The vendor list tells the two Rams apart by their company.
    await page.goto('/billing?tab=vendors')
    await page.getByPlaceholder(/^Search name, phone/).fill('Ram')
    await expect(page.getByText(RAM.company).first()).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText('Ram Electricals').first()).toBeVisible({ timeout: 20_000 })
    await shot(page, '01-vendors')
  })

  test('from the vendor\u2019s page: a purchase order with the lines, the payment choice and a note, sent at once', async () => {
    const { page } = admin
    const dialog = await newOrderFromVendorPage(page)
    // The picker tells the two Rams apart, and the vendor's own credit days are the days to pay.
    await expect(dialog.getByLabel('Vendor', { exact: true }).locator('option', { hasText: `Ram · ${RAM.company}` })).toHaveCount(1)
    await expect(dialog.getByLabel('Vendor', { exact: true }).locator('option', { hasText: 'Ram · Ram Electricals' })).toHaveCount(1)
    await expect(dialog.getByLabel('Days to pay after the bill')).toHaveValue('30')
    await addLine(dialog, CAM, '100', '1000')
    await addLine(dialog, NVR, '2', '5000')
    // Payment: on credit (pay later, with the days) or full payment (in advance, or on delivery).
    const credit = dialog.getByRole('radio', { name: 'On credit' })
    const full = dialog.getByRole('radio', { name: 'Full payment' })
    await expect(credit).toBeChecked()
    await full.click()
    await expect(dialog.getByRole('radio', { name: 'Advance' })).toBeChecked()
    await expect(dialog.getByRole('radio', { name: 'On delivery' })).toBeVisible()
    await expect(dialog.getByLabel('Days to pay after the bill')).toHaveCount(0)
    await credit.click()
    await expect(dialog.getByLabel('Days to pay after the bill')).toBeVisible()
    await dialog.getByLabel('Note to the vendor (optional)').fill(NOTE)
    // 100 x 1,000 + 2 x 5,000 = 1,10,000; with 18% GST 1,29,800
    await expect(dialog).toContainText('₹1,29,800.00')
    await shot(page, '02-new-order')
    orders.credit = await send(page, dialog)
    await expect(page.getByText(`${orders.credit.number} sent to Ram`)).toBeVisible()

    // The order opens: waiting for the vendor, with the note, and what the company is told next.
    const sheet = page.getByRole('dialog', { name: `${orders.credit.number} · Ram` })
    await expect(sheet.getByRole('region', { name: 'Vendor', exact: true })).toContainText('Waiting for vendor to approve')
    await expect(sheet.getByRole('region', { name: 'Vendor', exact: true })).toContainText(`Your note to the vendor: ${NOTE}`)
    await expect(sheet.getByRole('region', { name: 'Vendor', exact: true })).toContainText('You are told as soon as they approve or decline it')
    await shot(page, '03-order-sent')
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(/tab=buying/)
    await expect(row(page, orders.credit)).toContainText('Waiting for vendor to approve')
    await expect(row(page, orders.credit)).toContainText('Ram')
    // An order to the other Ram, for "the vendor sees only its own".
    orders.other = await (async () => {
      const r = await page.request.post('/api/v1/procure/orders', { headers: admin.auth, data: { vendorId: otherVendorId, terms: 'advance', items: [{ name: `Other Ram's ${stamp} item`, qty: 1, unitPrice: 100 }] } })
      expect(r.status()).toBe(201)
      const o = (await r.json()).data
      return { id: o.id, number: o.number }
    })()
  })

  test('the vendor signs in to its portal: sees its own orders, this one with our note and terms, and only this one', async ({ browser }) => {
    ram = await person(browser, RAM_EMAIL)
    vendorCtx = ram.ctx
    const { page } = ram
    await page.goto('/portal/orders')
    await expect(page.getByRole('link', { name: orders.credit.number })).toBeVisible()
    await expect(page.getByRole('link', { name: orders.other.number })).toHaveCount(0) // the other Ram's order is not its own
    await page.getByRole('link', { name: orders.credit.number }).click()
    await expect(page.getByText('Waiting for your answer')).toBeVisible()
    await expect(page.getByText(`Note from us: ${NOTE}`)).toBeVisible()
    await expect(page.getByText(/On credit/).first()).toBeVisible()
    await expect(page.getByText('₹1,29,800.00').first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Approve order' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Decline', exact: true })).toBeVisible()
    // Nothing of the company's own: not the other vendor, not the company's request or quote numbers.
    await expect(page.locator('main')).not.toContainText('Ram Electricals')
    // Asking for another vendor's order by its address is a refusal.
    const other = await page.request.get(`/api/v1/portal/vendor/orders/${orders.other.id}`, { headers: ram.auth })
    expect(other.status()).toBe(404)
    await shot(page, '04-vendor-order')
  })

  test('the vendor approves: the Super Admin is told at once, by a toast, the bell, the list and the order\u2019s journey', async () => {
    const { page } = admin
    await page.goto('/billing?tab=buying&view=orders')
    await expect(row(page, orders.credit)).toContainText('Waiting for vendor to approve')
    const v = ram.page
    await v.getByRole('button', { name: 'Approve order' }).click()
    await expect(v.getByText(`You approved ${orders.credit.number}`).first()).toBeVisible()
    await expect(v.getByRole('button', { name: 'Approve order' })).toHaveCount(0)
    await expect(v.getByText(/once approved, its price and terms do not change|You approved it/i).first()).toBeVisible()
    // No reload on the Super Admin's page: the toast comes live, and the list row changes by itself.
    await expect(page.getByText(`Ram approved ${orders.credit.number}`).first()).toBeVisible()
    await expect(row(page, orders.credit)).toContainText('Approved by vendor')
    await expect(row(page, orders.credit)).toContainText('approved')
    await expect(row(page, orders.credit)).toContainText('by Ram at RamCO')
    await shot(page, '05-admin-approved')
    // The bell holds it, with what it is and who.
    await bell(page).click()
    const menu = page.getByRole('menu')
    await expect(menu).toContainText(`Ram approved ${orders.credit.number}`)
    await expect(menu).toContainText('Ram at RamCO approved the order worth ₹1,29,800')
    await shot(page, '06-admin-bell')
    // It leads to the order, whose journey shows the approval.
    await menu.getByText(`Ram approved ${orders.credit.number}`).first().click()
    const sheet = page.getByRole('dialog', { name: `${orders.credit.number} · Ram` })
    await expect(sheet.getByRole('region', { name: 'Vendor', exact: true })).toContainText('Approved by vendor')
    await expect(sheet.getByRole('region', { name: 'Vendor', exact: true })).toContainText('by Ram at RamCO')
    const journey = sheet.getByRole('region', { name: 'Order journey' })
    await expect(journey.getByRole('list', { name: 'Stages' })).toContainText('Approved by the vendor')
    await expect(journey.getByRole('list', { name: 'What happened, oldest first' })).toContainText('Ram approved the order')
    await shot(page, '07-admin-journey')
    await page.keyboard.press('Escape')
  })

  test('a login that may not see purchasing is not told; the vendor cannot approve twice, or change the price or terms', async ({ browser }) => {
    // Sales has no purchasing at all: no purchase orders, and nothing about this one in its bell.
    sales = await person(browser, 'sales@demo.local')
    const denied = await sales.page.request.get('/api/v1/procure/orders', { headers: sales.auth })
    expect(denied.status()).toBe(403)
    const told = (await (await sales.page.request.get('/api/v1/notifications', { headers: sales.auth })).json()).data as { items: { type: string; title: string }[] }
    const aboutOrders = told.items.filter((n) => n.type === 'purchase.order')
    expect(aboutOrders, JSON.stringify(aboutOrders)).toEqual([])

    // Approved once: a second approval, or a decline after it, is refused, and nothing on the order changes.
    const h = { headers: ram.auth }
    expect((await ram.page.request.post(`/api/v1/portal/vendor/orders/${orders.credit.id}/accept`, h)).status()).toBe(409)
    expect((await ram.page.request.post(`/api/v1/portal/vendor/orders/${orders.credit.id}/decline`, { ...h, data: { reason: 'changed my mind' } })).status()).toBe(409)
    // There is no way to change it: not from the screen (no field to edit), not from the API.
    await ram.page.goto(`/portal/orders/${orders.credit.id}`)
    await expect(ram.page.getByText('You approved it').first()).toBeVisible()
    await expect(ram.page.locator('main').getByRole('textbox')).toHaveCount(0)
    expect((await ram.page.request.patch(`/api/v1/portal/vendor/orders/${orders.credit.id}`, { ...h, data: { terms: 'advance' } })).status()).toBe(404)
    const accept = await ram.page.request.post(`/api/v1/portal/vendor/orders/${orders.credit.id}/accept`, { ...h, data: { terms: 'advance', items: [{ unitPrice: 1 }] } })
    expect(accept.status()).toBe(409)
    const mine = (await (await ram.page.request.get(`/api/v1/portal/vendor/orders/${orders.credit.id}`, h)).json()).data
    expect(mine).toMatchObject({ terms: 'credit', creditDays: 30, totals: { grandTotal: 12980000 } })
    // And the Super Admin was told once, not twice.
    const all = (await (await admin.page.request.get('/api/v1/notifications', { headers: admin.auth })).json()).data
    expect(JSON.stringify(all).split(`Ram approved ${orders.credit.number}`).length - 1).toBe(1)
  })

  test('the vendor declines with a reason: the Super Admin is told, the order shows it, and it cannot be approved after', async () => {
    const { page } = admin
    const dialog = await newOrderFromVendorPage(page)
    await addLine(dialog, CAM, '5', '1000')
    await dialog.getByRole('radio', { name: 'Full payment' }).click()
    await dialog.getByRole('radio', { name: 'On delivery' }).click()
    orders.full = await send(page, dialog)
    await page.getByRole('dialog', { name: `${orders.full.number} · Ram` }).waitFor()
    await page.keyboard.press('Escape')
    await page.goto('/billing?tab=buying&view=orders')
    await expect(row(page, orders.full)).toContainText('Waiting for vendor to approve')

    const v = ram.page
    await v.goto(`/portal/orders/${orders.full.id}`)
    await expect(v.getByText(/Full payment on delivery|on delivery/i).first()).toBeVisible()
    await v.getByRole('button', { name: 'Decline', exact: true }).click()
    await expect(v.getByRole('button', { name: 'Decline order' })).toBeDisabled() // a reason is needed
    await v.getByLabel('Why can you not take this order?').fill('Out of stock until March')
    await v.getByRole('button', { name: 'Decline order' }).click()
    await expect(v.getByText(`You declined ${orders.full.number}`).first()).toBeVisible()

    await expect(page.getByText(`Ram declined ${orders.full.number}`).first()).toBeVisible()
    await expect(row(page, orders.full)).toContainText('Vendor declined')
    await shot(page, '08-admin-declined')
    await row(page, orders.full).getByRole('button').click()
    const sheet = page.getByRole('dialog', { name: `${orders.full.number} · Ram` })
    await expect(sheet.getByRole('region', { name: 'Vendor', exact: true })).toContainText('Out of stock until March')
    await page.keyboard.press('Escape')
    // A declined order is over: it cannot be approved afterwards.
    expect((await v.request.post(`/api/v1/portal/vendor/orders/${orders.full.id}/accept`, { headers: ram.auth })).status()).toBe(409)
  })

  test('an order the company cancelled cannot be approved: the vendor is told so, and the company is not told it was approved', async () => {
    const { page } = admin
    const dialog = await newOrderFromVendorPage(page)
    await addLine(dialog, CAM, '3', '1000')
    await dialog.getByRole('radio', { name: 'Full payment' }).click()
    orders.race = await send(page, dialog)
    await page.getByRole('dialog', { name: `${orders.race.number} · Ram` }).waitFor()

    // The vendor has the order open, with the Approve button, when the company cancels it.
    const v = ram.page
    await v.goto(`/portal/orders/${orders.race.id}`)
    await expect(v.getByRole('button', { name: 'Approve order' })).toBeVisible()
    // The vendor presses Approve and the request is held on its way; the company cancels; then the request reaches the server.
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    await v.route('**/api/v1/portal/vendor/orders/*/accept', async (route) => { await gate; await route.continue() })
    await v.getByRole('button', { name: 'Approve order' }).click()
    await page.getByRole('button', { name: 'Cancel the order' }).click()
    await expect(page.getByText('Order cancelled').first()).toBeVisible()
    release()
    await expect(v.getByText(/cancelled/i).first()).toBeVisible()
    await expect(v.getByText(`You approved ${orders.race.number}`)).toHaveCount(0)
    await shot(v, '09-vendor-cancelled')
    // The vendor's screen shows the truth: cancelled, with no Approve button.
    await expect(v.getByRole('button', { name: 'Approve order' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await bell(page).click()
    await expect(page.getByRole('menu')).not.toContainText(`Ram approved ${orders.race.number}`)
    await page.keyboard.press('Escape')
    const mine = (await (await ram.page.request.get(`/api/v1/portal/vendor/orders/${orders.race.id}`, { headers: ram.auth })).json()).data
    expect(mine.vendorState).not.toBe('accepted')
  })
})
