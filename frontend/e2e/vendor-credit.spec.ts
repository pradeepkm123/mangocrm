import { test, expect, PASSWORD, signIn } from './fixtures'
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * The owner's story, credit limit part (docs/VENDOR_SCM_PLAN.md, decisions 3 and 4): the company buys from one vendor ("Ram", the
 * company "RamCO Dealer Pvt Ltd", made here through the real screens, not in the demo data). The vendor starts with the company's
 * default limit (Rs 5,00,000, a setting). An order on credit within it goes; one past it is REFUSED with the amounts, and the order
 * screen offers two ways out as buttons: pay in full instead, or ask the vendor for a higher limit. The vendor decides in its portal
 * and only its approval changes the limit; the company is told at once; the same order then goes through. Paying in full is never
 * refused. The vendor sees its own limit and use, nothing of any other vendor.
 * It signs in twice (the Super Admin and the vendor's portal login): well under the limit of 30 sign-ins per 15 minutes.
 */

const SHOTS = process.env.VCREDIT_SHOTS || ''
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

async function person(browser: Browser, email: string) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  // The month-end backup reminder opens a dialog over an admin's page in the first days of a month: "Remind me later".
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  const page = await ctx.newPage()
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 90_000 })
  await signIn(page, email)
  const auth = { authorization: (await authed).headers().authorization }
  return { ctx, page, auth }
}

const stamp = Date.now()
const RAM = { name: `Ram ${stamp}`, company: 'RamCO Dealer Pvt Ltd' }
const RAM_EMAIL = `ram.${stamp}@example.com`
const OTHER = { name: `Other Vendor ${stamp}` }

let admin: Awaited<ReturnType<typeof person>>
let ram: Awaited<ReturnType<typeof person>>
let ramId = ''
let vendorCtx: BrowserContext | null = null

/** The credit card on an order screen. */
const card = (dialog: Locator) => dialog.getByRole('region', { name: `Credit from ${RAM.name}` })

async function newOrderDialog(page: Page) {
  await page.goto('/billing?tab=buying')
  await page.getByRole('radio', { name: 'Purchase orders' }).click()
  await page.getByRole('button', { name: 'New purchase order' }).click()
  const dialog = page.getByRole('dialog', { name: 'New purchase order' })
  await dialog.getByLabel('Vendor', { exact: true }).selectOption(ramId)
  return dialog
}

/** One typed line with its price in rupees (before GST; 18% is the default). */
async function addLine(dialog: Locator, name: string, qty: string, price: string) {
  await dialog.getByLabel('Search product by name, SKU or HSN, or scan a barcode').fill(name)
  await dialog.getByLabel('Quantity to add').fill(qty)
  await dialog.getByLabel('Quantity to add').press('Enter')
  await dialog.getByLabel(`Price of ${name}`).fill(price)
}

test.describe('The vendor credit limit binds', () => {
  test.describe.configure({ mode: 'serial', timeout: 90_000 })
  test.use({ actionTimeout: 30_000 })

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000)
    admin = await person(browser, 'admin@demo.local')
  })
  test.afterAll(async () => {
    await admin?.ctx.close()
    await vendorCtx?.close()
  })

  test('the default limit with a new vendor is a company setting, Rs 5,00,000 to start', async () => {
    const { page } = admin
    await page.goto('/billing?tab=settings')
    const field = page.getByLabel('Default credit limit with a new vendor (₹)')
    await expect(field).toHaveValue('500000') // read from the server: the company setting, not a number in the screen
    await expect(page.getByText(/An order or bill that would go past it is refused; paying in full is never refused/)).toBeVisible()
    // It can be changed, and is kept.
    await field.fill('600000')
    await page.getByRole('button', { name: 'Save billing settings' }).click()
    await expect(page.getByText('Billing settings saved')).toBeVisible()
    await page.reload()
    await expect(page.getByLabel('Default credit limit with a new vendor (₹)')).toHaveValue('600000')
    await page.getByLabel('Default credit limit with a new vendor (₹)').fill('500000')
    await page.getByRole('button', { name: 'Save billing settings' }).click()
    await expect(page.getByText('Billing settings saved')).toBeVisible()
    await shot(page, '01-settings')
  })

  test('Ram of RamCO Dealer Pvt Ltd is added through the screen and starts with the default limit', async ({ request }) => {
    const { page, auth } = admin
    await page.goto('/billing?tab=vendors&add=1')
    const form = page.getByRole('dialog', { name: 'New vendor' })
    await form.getByLabel('Name', { exact: true }).fill(RAM.name)
    await form.getByLabel('Company').fill(RAM.company)
    await form.getByLabel('Phone', { exact: true }).fill('9840077001')
    await form.getByLabel('Credit days').fill('30')
    // No limit of its own: the form says what happens then.
    await expect(form.getByText(/Blank: the company's default, ₹5,00,000/)).toBeVisible()
    const made = page.waitForResponse((r) => r.url().endsWith('/api/v1/billing/vendors') && r.request().method() === 'POST')
    await form.getByRole('button', { name: 'Save vendor' }).click()
    ramId = (await (await made).json()).data.id
    // Another vendor with a limit of its own, for the vendor-sees-its-own-figures check later.
    await page.request.post('/api/v1/billing/vendors', { headers: auth, data: { name: OTHER.name, phone: '9840077002', creditLimit: 77700 } })
    // Its portal login, accepted with the demo password (an invitation is not sent: there is no mail channel). Accepted from a client of its own:
    // accepting signs the person in, and that must not replace the Super Admin's session in this browser.
    const login = await (await page.request.post(`/api/v1/partners/vendor/${ramId}/logins`, { headers: auth, data: { name: 'Ram at RamCO', email: RAM_EMAIL } })).json()
    const token = new URL(login.data.devInviteLink).searchParams.get('token')
    const accepted = await request.post('/api/v1/auth/accept-invite', { data: { token, password: PASSWORD } })
    expect(accepted.ok()).toBeTruthy()

    await page.goto(`/billing?tab=vendors&vendor=${ramId}`)
    const credit = page.locator('section', { has: page.getByRole('heading', { name: 'Credit from this vendor' }) })
    await expect(credit).toContainText('Credit limit')
    await expect(credit).toContainText('₹5,00,000.00')
    await expect(credit).toContainText('The company default, until it sets its own')
    await expect(credit).toContainText('30 days to pay')
    await expect(credit).toContainText('is refused. Paying in full is never refused.')
    await shot(page, '02-vendor-window')
  })

  test('an order on credit within the limit goes; the card shows limit, owed and available from the server', async () => {
    const { page } = admin
    const dialog = await newOrderDialog(page)
    await addLine(dialog, 'Camera 4MP Bullet', '1', '300000')
    const c = card(dialog)
    await expect(c).toContainText('The company\'s default limit')
    await expect(c).toContainText('₹5,00,000.00') // the limit
    await expect(c).toContainText('₹3,54,000.00') // after this order: ₹3,00,000 + 18% GST
    await expect(c.getByRole('alert')).toHaveCount(0)
    await shot(page, '03-order-within')
    await dialog.getByRole('button', { name: 'Send to vendor' }).click()
    await expect(page.getByText(/^PO\/.+ sent to Ram/)).toBeVisible()
  })

  test('an order past the limit is refused with the amounts, and the two ways out are buttons', async () => {
    const { page } = admin
    const dialog = await newOrderDialog(page)
    await addLine(dialog, 'Camera 2MP Dome', '1', '200000') // ₹2,36,000 with GST: ₹3,54,000 + ₹2,36,000 = ₹5,90,000
    const c = card(dialog)
    // Said before sending, from the same figures...
    await expect(c.getByRole('alert')).toContainText('past the company\'s default limit of ₹5,00,000.00')
    await expect(c.getByRole('alert')).toContainText('It will be refused.')
    // ...and the server refuses it all the same, in its own words.
    const refused = page.waitForResponse((r) => r.url().endsWith('/api/v1/procure/orders') && r.request().method() === 'POST')
    await dialog.getByRole('button', { name: 'Send to vendor' }).click()
    expect((await refused).status()).toBe(409)
    const alert = c.getByRole('alert')
    await expect(alert).toContainText(`This would take what you owe ${RAM.name} past the company's default limit of ₹5,00,000.`)
    await expect(alert).toContainText('Owed and ordered on credit: ₹3,54,000; this one: ₹2,36,000; room left: ₹1,46,000.')
    await expect(alert).toContainText(`Pay in full instead, or ask ${RAM.name} for a higher limit.`)
    await expect(alert.getByRole('button', { name: 'Pay in full instead' })).toBeVisible()
    await expect(alert.getByRole('button', { name: `Ask ${RAM.name} for a higher limit` })).toBeVisible()
    await shot(page, '04-refused')
    // Nothing was made.
    const orders = (await (await page.request.get(`/api/v1/procure/orders`, { headers: admin.auth })).json()).data as { vendorId: string }[]
    expect(orders.filter((o) => String(o.vendorId) === ramId)).toHaveLength(1)

    // Way out 2: ask this vendor for a higher limit, with the amount the order needs and the reason filled in.
    await alert.getByRole('button', { name: `Ask ${RAM.name} for a higher limit` }).click()
    const ask = page.getByRole('dialog', { name: `Ask ${RAM.name} for more credit` })
    await expect(ask.getByLabel('How much more (₹)')).toHaveValue('90000') // the shortfall: ₹5,90,000 - ₹5,00,000
    await expect(ask.getByLabel('Why (they see this)')).toHaveValue(/I need room for a purchase order of ₹2,36,000/)
    await ask.getByRole('button', { name: 'Send request' }).click()
    await expect(page.getByText(`Sent to ${RAM.name}: the limit changes when they approve`)).toBeVisible()
    // The card now says it is waiting for the vendor.
    await expect(c).toContainText(`Waiting for ${RAM.name} to answer CLR/`)
    await expect(c.getByRole('button', { name: `Ask ${RAM.name} for a higher limit` })).toHaveCount(0)
    await shot(page, '05-asked')
  })

  test('the vendor approves in its portal; the company is told at once; the same order then goes through, at 100% of the new limit', async ({ browser }) => {
    const { page } = admin
    // The vendor's own browser.
    ram = await person(browser, RAM_EMAIL)
    vendorCtx = ram.ctx
    const v = ram.page
    await v.goto('/portal/credit')
    await expect(v.getByText('We ask for more credit')).toBeVisible()
    await expect(v.getByText(/from ₹5,00,000\.00 to ₹5,90,000\.00 \(₹90,000\.00 more\)/)).toBeVisible()
    await expect(v.getByText(/I need room for a purchase order of ₹2,36,000/)).toBeVisible()
    // It sees its starting limit and what the company owes and has ordered: its own figures.
    await expect(v.getByText('Starting limit: you have not set your own')).toBeVisible()
    await shot(v, '06-vendor-portal-request')
    await v.getByRole('button', { name: 'Answer' }).click()
    await v.getByRole('button', { name: /^Approve ₹5,90,000/ }).click()
    await expect(v.getByText('Approved: your credit limit is changed')).toBeVisible()
    await expect(v.getByText('₹5,90,000.00').first()).toBeVisible()

    // The company was told at once: the notice pops up on the screen it has open (the order dialog is still there, so the bell is behind it),
    // and it is in the bell's list. The limit is the vendor's own now.
    const told = new RegExp(`${RAM.name} approved your request for more credit`)
    await expect(page.getByText(told).first()).toBeVisible({ timeout: 20_000 })
    const notices = (await (await page.request.get('/api/v1/notifications', { headers: admin.auth })).json()).data as { items: { title: string }[] }
    expect(notices.items.some((n) => told.test(n.title))).toBe(true)
    const limit = (await (await page.request.get(`/api/v1/procure/vendors/${ramId}/credit`, { headers: admin.auth })).json()).data
    expect(limit).toMatchObject({ limit: 59000000, ownLimit: 59000000, isDefault: false })

    // The order that was refused now goes through (the dialog is the same one, still open).
    const dialog = page.getByRole('dialog', { name: 'New purchase order' })
    await expect(card(dialog)).toContainText('₹5,90,000.00')
    await expect(card(dialog).getByRole('alert')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Send to vendor' }).click()
    await expect(page.getByText(/^PO\/.+ sent to Ram/).first()).toBeVisible()
    // It took the company to 100% of the limit. The screen says so (the reply's warning and the notice itself pop up: two toasts) ...
    await expect(page.getByText(new RegExp(`100% of ${RAM.name}'s credit limit is used`)).first()).toBeVisible()
    // ... and both sides are told, once each (the alert at 80% and over is one per crossing).
    const titles = async (who: { page: Page; auth: { authorization: string } }) => ((await (await who.page.request.get('/api/v1/notifications', { headers: who.auth })).json()).data as { items: { title: string }[] }).items.map((n) => n.title)
    expect((await titles(admin)).filter((t) => t === `100% of ${RAM.name}'s credit limit is used`)).toHaveLength(1)
    expect((await titles(ram)).filter((t) => /has used 100% of your credit limit$/.test(t))).toHaveLength(1)
    await shot(page, '07-after-approval')
    const mine = await (await v.request.get('/api/v1/portal/vendor/credit', { headers: ram.auth })).json()
    expect(mine.data).toMatchObject({ limit: 59000000, committed: 59000000, available: 0, usedPct: 100 })
  })

  test('paying in full is never refused; "Pay in full instead" switches the order to it', async () => {
    const { page } = admin
    const dialog = await newOrderDialog(page)
    await addLine(dialog, 'Camera 8MP PTZ', '1', '100000')
    const refused = page.waitForResponse((r) => r.url().endsWith('/api/v1/procure/orders') && r.request().method() === 'POST')
    await dialog.getByRole('button', { name: 'Send to vendor' }).click()
    expect((await refused).status()).toBe(409) // the limit is used up
    const alert = card(dialog).getByRole('alert')
    await expect(alert).toContainText('room left: ₹0.')
    await alert.getByRole('button', { name: 'Pay in full instead' }).click()
    await expect(card(dialog)).toContainText(`Paid in full: this is not counted against ${RAM.name}'s credit limit.`)
    await expect(card(dialog).getByRole('alert')).toHaveCount(0)
    await shot(page, '08-pay-in-full')
    await dialog.getByRole('button', { name: 'Send to vendor' }).click()
    await expect(page.getByText(/^PO\/.+ sent to Ram/).first()).toBeVisible()
    // The limit figures did not move: a full-payment order is not credit.
    const c = (await (await page.request.get(`/api/v1/procure/vendors/${ramId}/credit`, { headers: admin.auth })).json()).data
    expect(c).toMatchObject({ limit: 59000000, committed: 59000000, available: 0 })
  })

  test('the vendor sees its own limit and use only, never another vendor\'s', async () => {
    const v = ram.page
    await v.goto('/portal/credit')
    await expect(v.getByText('Credit limit', { exact: true })).toBeVisible()
    await expect(v.getByText('₹5,90,000.00').first()).toBeVisible()
    const text = await v.locator('main').innerText()
    expect(text).not.toContain(OTHER.name)
    expect(text).not.toMatch(/77,?700/)
    await shot(v, '09-vendor-own-figures')
  })
})
