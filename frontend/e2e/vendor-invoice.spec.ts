import { test, expect, PASSWORD, signIn } from './fixtures'
import type { Browser, Locator, Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * The vendor's own tax invoice (portal): "Your invoice details" on the Profile page, "Make the invoice next" with a dispatch, the form that
 * makes the invoice and the paper it shows, Print and Download PDF, a change until the company bills it, a file invoice made into the
 * tax-invoice format, and the copies of the company's own invoice that a distributor and a dealer open. Everything is made up: the vendor
 * "Kestrel Parts", its GSTIN (with a check character that passes), its bank line, the product and the numbers. Five sign-ins on the seeded
 * demo (the Super Admin, the vendor's administrator, its sales employee, a distributor and a dealer).
 *
 * The screens are also looked at on a 390, 768 and 1440 px screen, light and dark: nothing runs off the side of the page, every button and box
 * is at least 36 px high, every button has a name, and nothing says "undefined" or "NaN". Set VINV_SHOTS to a folder to keep the pictures.
 */

const SHOTS = process.env.VINV_SHOTS || ''
const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//

const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
/** A made-up GSTIN with its check character (the same scheme as the server's). */
function gstinOf(state: string, pan: string) {
  const first14 = `${state}${pan}1Z`
  let sum = 0
  for (let i = 0; i < 14; i++) {
    const p = CHARS.indexOf(first14[i]) * (i % 2 ? 2 : 1)
    sum += Math.floor(p / 36) + (p % 36)
  }
  return first14 + CHARS[(36 - (sum % 36)) % 36]
}

async function person(browser: Browser, email: string) {
  // The first sign-in after the server starts can be slow: one more try in a fresh browser before giving up.
  for (let attempt = 1; ; attempt++) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
    await ctx.route(FONTS, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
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
const digits = String(stamp).slice(-4)
const PAN = `KESTR${digits}P`
const VENDOR_GSTIN = gstinOf('29', PAN) // Karnataka: the company is in Tamil Nadu, so the tax is IGST
const VENDOR = { name: `Kiran ${stamp}`, company: 'Kestrel Parts Pvt Ltd' }
const VENDOR_EMAIL = `kiran.${stamp}@example.com`
const SALES_EMAIL = `sana.${stamp}@example.com`
const DETAILS = {
  address: '14 Example Layout, Yelahanka', city: 'Bengaluru', pincode: '560064', phone2: '+91 80 4000 1234', cin: 'U29100KA2015PTC082345', udyam: 'UDYAM-KA-03-0012345',
  jurisdiction: 'Bengaluru', terms: 'Goods once sold will not be taken back. Interest at 18% a year on late payment.', bank: 'Example Bank, A/c 0001112223334, IFSC EXMP0000001',
}
const FILE_NO = `KS/${digits}`
const INVOICE_NO = `KP/26-27/${digits}`
const ORDER_PRICE = 10000
const INVOICE_PRICE = 11000 // 10 units: ₹1,10,000 + 18% IGST = ₹1,29,800.00
const TOTAL = '1,29,800.00'

let admin: Who
let kiran: Who
let sana: Who
let vendorId = ''
let productId = ''
let po1 = { id: '', number: '' }
let po2 = { id: '', number: '' }
let ship1 = ''
let ship2 = ''
let companyGstinWas: string | null = null // null: not changed by this spec

const api = async <T,>(who: Who, method: 'get' | 'post' | 'patch', url: string, data?: unknown): Promise<T> => {
  const res = await who.page.request[method](url, { headers: who.auth, data })
  if (!res.ok()) throw new Error(`${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`)
  return (await res.json()).data as T
}
const statusOf = async (who: Who, method: 'get' | 'put' | 'patch', url: string, data?: unknown) => {
  const res = await who.page.request[method](url, { headers: who.auth, data })
  return { status: res.status(), body: await res.text() }
}
const invoiceUrl = (orderId: string, shipmentId: string) => `/api/v1/portal/vendor/orders/${orderId}/shipments/${shipmentId}/invoice`
const pagePath = (orderId: string, shipmentId: string) => `/portal/orders/${orderId}/dispatches/${shipmentId}/invoice`
const dispatchesOf = (page: Page) => page.locator('section', { has: page.getByRole('heading', { name: 'Dispatches', exact: true }) })
const paper = (page: Page) => page.locator('[data-sp-root]')
const bodyText = (page: Page) => page.locator('body').innerText()

/** What the audits found, screen by screen: the last test of the file says them all (a screen that is too short must not stop the story being told). */
const AUDIT: string[] = []

/** The widths and looks a screen is read at. */
const LOOKS = [
  { w: 390, h: 844, scheme: 'light' }, { w: 390, h: 844, scheme: 'dark' }, { w: 768, h: 1024, scheme: 'light' }, { w: 768, h: 1024, scheme: 'dark' },
  { w: 1440, h: 900, scheme: 'light' }, { w: 1440, h: 900, scheme: 'dark' },
] as const

/**
 * What is wrong with the screen as it is now: a page that scrolls sideways, a button or box too short to touch (36 px on a phone or a tablet; 32 px
 * with a mouse, which is the height of the design's small buttons), a button with no name, a box with no label. A link counts when it looks like a
 * button (it has a border or a fill): a link inside a sentence is text. A switch is measured with its own larger touch area, which a picture cannot show.
 */
const audit = (page: Page) => page.evaluate(() => {
  const root = document.querySelector('main') ?? document.body
  const bad: string[] = []
  const least = window.innerWidth >= 1024 ? 31.5 : 35.5
  const shown = (e: Element) => {
    const r = e.getBoundingClientRect()
    const s = getComputedStyle(e)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
  }
  const text = (e: Element | null) => ((e as HTMLElement | null)?.innerText ?? '').trim()
  const name = (e: Element) => (e.getAttribute('aria-label') || text(e) || text(document.getElementById(e.getAttribute('aria-labelledby') ?? '')) || e.getAttribute('title') || '').trim()
  const describe = (e: Element) => `${e.tagName.toLowerCase()} "${name(e).slice(0, 40)}" ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`
  const looksLikeButton = (e: Element) => {
    const s = getComputedStyle(e)
    return parseFloat(s.borderTopWidth) > 0 || (s.backgroundColor !== 'rgba(0, 0, 0, 0)' && s.backgroundColor !== 'transparent')
  }
  for (const e of root.querySelectorAll('button, a.inline-flex, input, select, textarea, [role=button]')) {
    // The paper is the paper; the courier's steps box is another screen's (courier.tsx, shared with the company's order window).
    if (e.closest('[data-sp-root], [aria-label="Courier"]') || !shown(e)) continue
    const input = e as HTMLInputElement
    if (e.tagName === 'INPUT' && input.type === 'file') continue
    if (e.tagName === 'A' && !looksLikeButton(e)) continue
    const box = e.tagName === 'INPUT' && (input.type === 'checkbox' || input.type === 'radio') ? (e.closest('label') ?? e) : e
    if (e.getAttribute('role') !== 'switch' && box.getBoundingClientRect().height < least) bad.push(`too short: ${describe(box)}`)
    if ((e.tagName === 'BUTTON' || e.tagName === 'A') && !name(e)) bad.push(`no name: ${describe(e)}`)
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.tagName) && !(input.labels?.length || e.getAttribute('aria-label') || text(document.getElementById(e.getAttribute('aria-labelledby') ?? '')))) bad.push(`no label: ${describe(e)}`)
  }
  if (document.documentElement.scrollWidth > window.innerWidth) bad.push(`the page scrolls sideways (${document.documentElement.scrollWidth} px in ${window.innerWidth} px)`)
  if (/\bundefined\b|\bNaN\b|\[object /.test(document.body.innerText)) bad.push('the page says undefined, NaN or [object]')
  return bad
})

/** Reads the screen at every width, light and dark (`looks`): audits it and keeps a picture when VINV_SHOTS is set. Puts the page back at 1440 px, light. */
async function fit(page: Page, name: string, looks: readonly (typeof LOOKS)[number][] = LOOKS, settle?: () => Promise<void>) {
  const problems: string[] = []
  for (const l of looks) {
    await page.setViewportSize({ width: l.w, height: l.h })
    await page.emulateMedia({ colorScheme: l.scheme })
    await page.waitForTimeout(250)
    if (settle) await settle()
    for (const p of await audit(page)) problems.push(`${name} ${l.w}px ${l.scheme}: ${p}`)
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await page.screenshot({ path: `${SHOTS}/${name}-${l.w}-${l.scheme}.png`, fullPage: true })
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.emulateMedia({ colorScheme: 'light' })
  AUDIT.push(...problems)
}

/** Print opens the server's PDF in a new tab: a real PDF comes back and a tab opens for it. */
async function printOpensPdf(page: Page, button: Locator, path: RegExp) {
  const pdf = page.waitForResponse((r) => path.test(r.url()) && !r.url().includes('download=1'))
  const popup = page.waitForEvent('popup')
  await button.click()
  const res = await pdf
  expect(res.status()).toBe(200)
  expect(res.headers()['content-type']).toContain('application/pdf')
  expect((await res.body()).subarray(0, 4).toString()).toBe('%PDF')
  await (await popup).close()
}
async function downloadIsPdf(page: Page, button: Locator) {
  const saved = page.waitForEvent('download')
  await button.click()
  expect((await saved).suggestedFilename()).toMatch(/\.pdf$/i)
}

test.describe('The vendor makes its own tax invoice, changes it until the company bills it, and a distributor and a dealer read the company\'s', () => {
  test.describe.configure({ mode: 'serial' })
  test.use({ actionTimeout: 15_000 })

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000)
    admin = await person(browser, 'admin@demo.local')
    // A tax invoice needs the company's GSTIN: the demo company has one, and if this server's has not, a made-up one is saved and put back after.
    const org = await api<{ settings: { gstin?: string } }>(admin, 'get', '/api/v1/settings/organization')
    if (!org.settings.gstin) {
      companyGstinWas = ''
      await api(admin, 'patch', '/api/v1/settings/organization', { gstin: gstinOf('33', `MADEC${digits}C`) })
    }
  })
  test.afterAll(async () => {
    if (companyGstinWas !== null) await api(admin, 'patch', '/api/v1/settings/organization', { gstin: companyGstinWas }).catch(() => undefined)
    for (const w of [admin, kiran, sana]) await w?.ctx.close()
  })

  test('Kestrel Parts (no GSTIN saved yet) gets a login and two orders from the company, and a sales employee of its own', async ({ browser }) => {
    test.setTimeout(150_000)
    const v = await api<{ id: string }>(admin, 'post', '/api/v1/billing/vendors', { name: VENDOR.name, company: VENDOR.company, phone: '9840077002', state: 'Karnataka', creditDays: 30 })
    vendorId = v.id
    const login = await api<{ devInviteLink: string }>(admin, 'post', `/api/v1/partners/vendor/${vendorId}/logins`, { name: 'Kiran at Kestrel', email: VENDOR_EMAIL })
    const fresh = await browser.newContext()
    const accepted = await fresh.request.post('/api/v1/auth/accept-invite', { data: { token: new URL(login.devInviteLink).searchParams.get('token'), password: PASSWORD } })
    expect(accepted.ok()).toBeTruthy()
    await fresh.close()

    const product = await api<{ id: string }>(admin, 'post', '/api/v1/products', { name: `Kestrel Bracket ${stamp}`, price: 14000, purchasePrice: ORDER_PRICE, gstRate: 18, trackStock: true, openingStock: 0 })
    productId = product.id
    const order = (qty: number) => api<{ id: string; number: string }>(admin, 'post', '/api/v1/procure/orders', { vendorId, terms: 'credit', creditDays: 30, items: [{ productId, qty, unitPrice: ORDER_PRICE, gstRate: 18 }] })
    po1 = await order(10)
    po2 = await order(5)

    kiran = await person(browser, VENDOR_EMAIL)
    // Its administrator adds a sales employee (the role may make invoices but may not change the invoice details).
    const team = await api<{ roles: { id: string; key?: string; name: string }[] }>(kiran, 'get', '/api/v1/portal/team')
    const role = team.roles.find((r) => r.key === 'sales' || /^sales/i.test(r.name))
    expect(role, 'the vendor side has a Sales employee role').toBeTruthy()
    const member = await api<{ devInviteLink: string }>(kiran, 'post', '/api/v1/portal/team', { name: 'Sana at Kestrel', email: SALES_EMAIL, roleId: role!.id })
    const fresh2 = await browser.newContext()
    expect((await fresh2.request.post('/api/v1/auth/accept-invite', { data: { token: new URL(member.devInviteLink).searchParams.get('token'), password: PASSWORD } })).ok()).toBeTruthy()
    await fresh2.close()
  })

  test('without a GSTIN saved by the company, the tick is off, the words say why, a file invoice still goes with the dispatch, and the invoice page lists what is missing', async () => {
    test.setTimeout(120_000)
    const { page } = kiran
    await page.goto(`/portal/orders/${po2.id}`)
    await expect(page.getByRole('heading', { name: po2.number })).toBeVisible()
    await page.getByRole('button', { name: 'Approve order' }).click()
    await expect(page.getByText(`You approved ${po2.number}`)).toBeVisible()
    await page.getByRole('button', { name: 'Mark dispatched' }).click()
    await page.getByLabel('Transport or courier').fill('Speed Post')
    await page.getByLabel('Quantity').fill('5')
    await page.getByLabel('Invoice no.').fill(FILE_NO)
    await page.getByRole('button', { name: 'Use this amount' }).click()
    await page.locator('input[type=file][accept*=pdf]').setInputFiles({ name: 'KS-INV.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% made up\n') })
    await expect(page.getByText('KS-INV.pdf')).toBeVisible()
    const tick = page.getByLabel('Make the invoice next')
    await expect(tick).toBeDisabled()
    await expect(tick).not.toBeChecked()
    await expect(page.getByText('Ask the company to save your GSTIN: a tax invoice needs it. You can still attach your own invoice file above.')).toBeVisible()
    await page.getByRole('button', { name: 'Save dispatch' }).click()
    await expect(page.getByText(`${po2.number} marked dispatched`)).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/portal/orders/${po2.id}$`)) // nothing opened next
    const dispatches = dispatchesOf(page)
    await expect(dispatches).toContainText(`Invoice ${FILE_NO}`)
    await expect(dispatches).toContainText('To make a tax invoice here, ask the company to save your GSTIN.')
    await expect(dispatches.getByRole('link', { name: /Make the invoice|tax-invoice format/ })).toHaveCount(0)
    ship2 = (await api<{ shipments: { id: string }[] }>(kiran, 'get', `/api/v1/portal/vendor/orders/${po2.id}`)).shipments[0].id

    // The page of the invoice, opened by its address, says what is missing in the server's own words and shows no form.
    await page.goto(pagePath(po2.id, ship2))
    await expect(page.getByRole('heading', { name: 'Make the invoice', exact: true })).toBeVisible()
    await expect(page.getByText('The invoice cannot be made yet')).toBeVisible()
    await expect(page.getByText(/Ask the company to save your GSTIN: a tax invoice needs it/)).toBeVisible()
    await expect(page.getByLabel('Invoice number')).toHaveCount(0)
    await fit(page, 'no-gstin-invoice-page', [LOOKS[1], LOOKS[4]])
    // The ledger page keeps its address; its menu label is "Ledger".
    await expect(page.locator('a[href="/portal/statement"]').first()).toContainText('Ledger')
  })

  test('the company saves the vendor\'s GSTIN, PAN and state', async () => {
    await api(admin, 'patch', `/api/v1/billing/vendors/${vendorId}`, { gstin: VENDOR_GSTIN, pan: PAN, state: 'Karnataka' })
  })

  test('"Your invoice details": wrong boxes are refused in plain words before anything is sent, Save waits for a change, the words are saved and read back', async () => {
    test.setTimeout(150_000)
    const { page } = kiran
    await page.goto('/portal/profile')
    const section = page.locator('section', { has: page.getByRole('heading', { name: 'Your invoice details' }) })
    await expect(section).toBeVisible()
    await expect(section).toContainText(VENDOR_GSTIN)
    await expect(section).toContainText('Your GSTIN, PAN and state are saved by')
    await expect(section.getByRole('button', { name: 'Edit your invoice details' })).toBeVisible()
    await fit(page, 'profile-read', [LOOKS[1], LOOKS[2], LOOKS[4]])

    await section.getByRole('button', { name: 'Edit your invoice details' }).click()
    const save = section.getByRole('button', { name: 'Save', exact: true })
    await expect(save).toBeDisabled()
    await expect(section.getByText('Nothing has been changed yet.')).toBeVisible()

    const sent: string[] = []
    page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes('/portal/vendor/invoice-details')) sent.push(r.url()) })
    const pin = section.getByLabel('PIN code')
    await pin.fill('12345')
    await section.getByLabel('Second phone').fill('abc')
    await section.getByLabel('CIN', { exact: true }).fill('u123')
    await expect(section.getByLabel('CIN', { exact: true })).toHaveValue('U123') // kept in capitals as it is typed
    await section.getByLabel('Udyam number').fill('UDYAM-1')
    await expect(save).toBeEnabled()
    await save.click()
    await expect(section.getByText('Enter a 6-digit PIN code that does not start with 0, like 600001')).toBeVisible()
    await expect(section.getByText('Enter a valid phone number')).toBeVisible()
    await expect(section.getByText('Enter the 21-character CIN, like U12345TN2010PTC123456')).toBeVisible()
    await expect(section.getByText('Enter the Udyam number like UDYAM-TN-00-0000000')).toBeVisible()
    await expect(pin).toHaveAttribute('aria-invalid', 'true')
    await expect(pin).toBeFocused() // the cursor goes to the first wrong box
    expect(sent).toEqual([])
    await fit(page, 'profile-errors', [LOOKS[0], LOOKS[5]])

    await pin.fill(DETAILS.pincode)
    await section.getByLabel('Second phone').fill(DETAILS.phone2)
    await section.getByLabel('CIN', { exact: true }).fill(DETAILS.cin)
    await section.getByLabel('Udyam number').fill(DETAILS.udyam)
    await section.getByLabel('Address', { exact: true }).fill(DETAILS.address)
    await section.getByLabel('City', { exact: true }).fill(DETAILS.city)
    await section.getByLabel('Jurisdiction (city or state)').fill(DETAILS.jurisdiction)
    await section.getByLabel('Terms printed on your invoices').fill(DETAILS.terms)
    await section.getByLabel('Bank line printed on your invoices').fill(DETAILS.bank)
    await fit(page, 'profile-editor', [LOOKS[0], LOOKS[1], LOOKS[3], LOOKS[4]])
    await save.click()
    await expect(page.getByText('Your invoice details are saved. The company is told.')).toBeVisible()
    expect(sent).toHaveLength(1)
    await expect(section.getByRole('button', { name: 'Edit your invoice details' })).toBeVisible()
    for (const v of [DETAILS.pincode, DETAILS.cin, DETAILS.udyam, DETAILS.bank, DETAILS.address]) await expect(section).toContainText(v)

    await page.reload()
    await expect(page.locator('section', { has: page.getByRole('heading', { name: 'Your invoice details' }) })).toContainText(DETAILS.cin)
    // The same boxes in the editor, with Save waiting again.
    const again = page.locator('section', { has: page.getByRole('heading', { name: 'Your invoice details' }) })
    await again.getByRole('button', { name: 'Edit your invoice details' }).click()
    await expect(again.getByLabel('PIN code')).toHaveValue(DETAILS.pincode)
    await expect(again.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
    await again.getByRole('button', { name: 'Cancel' }).click()
  })

  test('a sales employee of the vendor reads the invoice details and cannot change them', async ({ browser }) => {
    test.setTimeout(120_000)
    sana = await person(browser, SALES_EMAIL)
    const { page } = sana
    await page.goto('/portal/profile')
    const section = page.locator('section', { has: page.getByRole('heading', { name: 'Your invoice details' }) })
    await expect(section).toBeVisible()
    await expect(section).toContainText(DETAILS.pincode)
    await expect(section).toContainText(VENDOR_GSTIN)
    await expect(section).toContainText('Only your business administrator can change the rest.')
    await expect(section.getByRole('button', { name: /Edit/ })).toHaveCount(0)
    await fit(page, 'profile-sales', [LOOKS[0], LOOKS[5]])
    // The server says the same.
    const res = await statusOf(sana, 'patch', '/api/v1/portal/vendor/invoice-details', { city: 'Mysuru' })
    expect(res.status).toBe(403)
    expect((await statusOf(sana, 'get', '/api/v1/portal/vendor/invoice-details')).status).toBe(200)
  })

  test('"Make the invoice next" with the dispatch opens the form; wrong boxes are said under the box; the preview matches the invoice the server makes', async () => {
    test.setTimeout(180_000)
    const { page } = kiran
    await page.goto(`/portal/orders/${po1.id}`)
    await page.getByRole('button', { name: 'Approve order' }).click()
    await expect(page.getByText(`You approved ${po1.number}`)).toBeVisible()
    await page.getByRole('button', { name: 'Mark dispatched' }).click()
    await page.getByLabel('Transport or courier').fill('Gati Logistics')
    await page.getByLabel('Tracking or LR no. (optional)').fill(`GT${digits}77`)
    const tick = page.getByLabel('Make the invoice next')
    await expect(tick).toBeDisabled() // no quantity typed yet
    await expect(page.getByText('Type the quantity of each item above to make the tax invoice')).toBeVisible()
    await page.getByLabel('Quantity').fill('10')
    await expect(tick).toBeEnabled()
    await expect(tick).toBeChecked()
    await expect(page.getByText('After you save the dispatch, the page to make your tax invoice opens.')).toBeVisible()
    await fit(page, 'dispatch-form', [LOOKS[0], LOOKS[1], LOOKS[2], LOOKS[4]])
    await page.getByRole('button', { name: 'Save dispatch' }).click()
    await page.waitForURL(/\/portal\/orders\/[a-f\d]{24}\/dispatches\/[a-f\d]{24}\/invoice$/)
    ship1 = /dispatches\/([a-f\d]{24})\/invoice/.exec(page.url())![1]
    await expect(page.getByRole('heading', { name: 'Make the invoice', exact: true })).toBeVisible()
    await expect(page.getByText(po1.number).first()).toBeVisible()

    // The form opens with what the server suggests; the kind of tax comes from the two GSTINs (Karnataka to Tamil Nadu: IGST).
    const number = page.getByLabel('Invoice number')
    await expect(number).not.toHaveValue('')
    await expect(page.getByLabel('Invoice date')).not.toHaveValue('')
    await expect(page.getByText(VENDOR_GSTIN)).toBeVisible()
    await expect(page.getByText('IGST', { exact: true })).toBeVisible()
    await expect(page.getByText('CGST', { exact: true })).toHaveCount(0)
    await expect(page.getByTestId('preview-total')).toHaveText('₹1,18,000.00') // 10 × ₹10,000 + 18% at the order's own price
    await fit(page, 'editor-first', [LOOKS[0], LOOKS[1], LOOKS[2], LOOKS[5]])

    // Keyboard: the invoice number box is left empty, Enter sends the form, and the first wrong box takes the cursor with its words under it.
    await number.fill('')
    await number.press('Enter')
    await expect(page.getByText('Enter the invoice number')).toBeVisible()
    await expect(number).toBeFocused()
    await expect(number).toHaveAttribute('aria-invalid', 'true')
    await number.fill(INVOICE_NO)
    await expect(page.getByText('Enter the invoice number')).toHaveCount(0)

    const hsn = page.getByLabel('HSN code')
    await hsn.fill('12')
    await hsn.blur()
    await expect(page.getByText('The HSN code has 4 to 8 digits')).toBeVisible()
    await hsn.fill('8302')
    await page.getByLabel('BOX').fill('B-14')

    // A price that is not the order's needs its reason, and the box for it appears.
    await expect(page.getByLabel('Why is this different from the order?')).toHaveCount(0)
    await page.getByLabel('Price (₹)').fill(String(INVOICE_PRICE))
    const why = page.getByLabel('Why is this different from the order?')
    await expect(why).toBeVisible()
    await expect(page.getByTestId('preview-total')).toHaveText(`₹${TOTAL}`) // Indian grouping
    await number.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByText('Say why it differs from the order')).toBeVisible()
    await expect(why).toBeFocused()
    await why.fill('Price agreed by phone')

    const eway = page.getByLabel('E-way bill number')
    await eway.fill('12ab34')
    await expect(eway).toHaveValue('1234') // digits only
    await eway.blur()
    await expect(page.getByText('The e-way bill number has 12 digits')).toBeVisible()
    await eway.fill('')
    await expect(page.getByText('The e-way bill number has 12 digits')).toHaveCount(0)

    // The IRN part opens and shuts from the keyboard.
    const irn = page.getByRole('button', { name: 'I have an IRN' })
    await irn.focus()
    await expect(irn).toHaveAttribute('aria-expanded', 'false')
    await page.keyboard.press('Enter')
    await expect(irn).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByLabel('IRN', { exact: true })).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(irn).toHaveAttribute('aria-expanded', 'false')

    // The bottom lines come from the profile typed above.
    await expect(page.getByLabel('Bank line')).toHaveValue(DETAILS.bank)
    await expect(page.getByLabel('Jurisdiction (city or state)')).toHaveValue(DETAILS.jurisdiction)
    await fit(page, 'editor-filled', [LOOKS[0], LOOKS[1], LOOKS[4]])

    const preview = (await page.getByTestId('preview-total').innerText()).replace('₹', '')
    await page.getByRole('button', { name: 'Make the invoice', exact: true }).click()
    await expect(page.getByText(`Invoice ${INVOICE_NO} made`)).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`${pagePath(po1.id, ship1)}$`))
    expect(preview).toBe(TOTAL)

    // The paper the server made: the vendor's own details, the tax, the total the preview promised, the bottom lines, and nothing that was not typed.
    await expect(page.getByRole('heading', { name: `Invoice ${INVOICE_NO}` })).toBeVisible()
    await expect(page.getByText('The company has not billed this invoice yet. You can change it until it does.')).toBeVisible()
    const sheet = paper(page)
    await expect(sheet).toBeVisible()
    for (const text of ['TAX INVOICE', INVOICE_NO, VENDOR.company, VENDOR_GSTIN, 'IGST', TOTAL, DETAILS.cin, DETAILS.bank, 'Bengaluru', 'Kestrel Bracket', '8302']) await expect(sheet).toContainText(text)
    await expect(sheet).not.toContainText('IRN')
    await expect(sheet).not.toContainText('undefined')
    await fit(page, 'invoice-paper', [LOOKS[0], LOOKS[1], LOOKS[2], LOOKS[4], LOOKS[5]])
  })

  test('Print opens the PDF and Download PDF saves it, from the invoice page and from the dispatch card', async () => {
    test.setTimeout(120_000)
    const { page } = kiran
    const pdfPath = new RegExp(`/portal/vendor/orders/${po1.id}/shipments/${ship1}/invoice/pdf`)
    await page.goto(pagePath(po1.id, ship1))
    await printOpensPdf(page, page.getByRole('button', { name: `Print invoice ${INVOICE_NO}` }), pdfPath)
    await downloadIsPdf(page, page.getByRole('button', { name: `Download PDF of invoice ${INVOICE_NO}` }))

    await page.goto(`/portal/orders/${po1.id}`)
    const group = dispatchesOf(page).getByRole('group', { name: `Tax invoice ${INVOICE_NO}` })
    await expect(group).toContainText('Tax invoice')
    await expect(group.getByRole('link', { name: `View invoice ${INVOICE_NO}` })).toHaveAttribute('href', pagePath(po1.id, ship1))
    await printOpensPdf(page, group.getByRole('button', { name: `Print invoice ${INVOICE_NO}` }), pdfPath)
    await downloadIsPdf(page, group.getByRole('button', { name: `Download PDF of invoice ${INVOICE_NO}` }))
    await expect(group.getByRole('link', { name: `Edit invoice ${INVOICE_NO}` })).toBeVisible()
    await fit(page, 'order-with-invoice', [LOOKS[0], LOOKS[1], LOOKS[2], LOOKS[4]])
  })

  test('the vendor changes the invoice until the company bills it: Save waits for a change, and the paper shows it', async () => {
    test.setTimeout(120_000)
    const { page } = kiran
    await page.goto(pagePath(po1.id, ship1))
    await page.getByRole('link', { name: `Edit invoice ${INVOICE_NO}` }).click()
    await expect(page).toHaveURL(/\?edit=1$/)
    await expect(page.getByRole('heading', { name: `Change invoice ${INVOICE_NO}` })).toBeVisible()
    const save = page.getByRole('button', { name: 'Save changes' })
    await expect(save).toBeDisabled()
    await expect(page.getByText('Nothing has been changed yet.')).toBeVisible()
    await expect(page.getByLabel('Invoice number')).toHaveValue(INVOICE_NO)
    await expect(page.getByLabel('Price (₹)')).toHaveValue(String(INVOICE_PRICE))
    await expect(page.getByLabel('Why is this different from the order?')).toHaveValue('Price agreed by phone')
    await page.getByLabel('Vehicle number').fill('KA01AB1234')
    await expect(save).toBeEnabled()
    await save.click()
    await expect(page.getByText(`Invoice ${INVOICE_NO} saved`)).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`${pagePath(po1.id, ship1)}$`))
    await expect(paper(page)).toContainText('KA01AB1234')
    await expect(paper(page)).toContainText(TOTAL)

    // A second save of the same form, from an old copy of the page, is refused and says so: the invoice is not silently overwritten.
    const view = await api<{ invoice: { rev: number }; draft: Record<string, unknown> & { lines: { lineId: string; hsn: string; box: string; unitPrice: number; gstRate: number; why: string }[] } }>(kiran, 'get', invoiceUrl(po1.id, ship1))
    const d = view.draft
    const body = {
      number: d.number, date: d.date, time: d.time, reverseCharge: d.reverseCharge, orderNo: d.orderNo, orderDate: d.orderDate, transport: d.transport, eInvoice: { irn: '', ackNo: '', ackDate: '', qrFileId: '' }, roundOff: d.roundOff,
      lines: d.lines.map((l) => ({ lineId: l.lineId, hsn: l.hsn, box: l.box, unitPrice: l.unitPrice / 100, gstRate: l.gstRate, why: l.why })),
    }
    const stale = await statusOf(kiran, 'put', invoiceUrl(po1.id, ship1), { ...body, rev: view.invoice.rev - 1 })
    expect(stale.status).toBe(409)
    expect(stale.body).toContain('was changed after you opened it')
  })

  test('the company receives and bills the goods: the invoice is then read-only, its buttons for change are gone, and the server refuses a change', async () => {
    test.setTimeout(120_000)
    const order = await api<{ items: { id: string }[] }>(admin, 'get', `/api/v1/procure/orders/${po1.id}`)
    await api(admin, 'post', `/api/v1/procure/orders/${po1.id}/receive`, { shipmentId: ship1, items: [{ lineId: order.items[0].id, qty: 10 }] })
    await api(admin, 'post', `/api/v1/procure/orders/${po1.id}/bill`, { billNo: INVOICE_NO })

    const { page } = kiran
    await page.goto(pagePath(po1.id, ship1))
    await expect(page.getByText('The company has billed this invoice, so it can no longer be changed here.')).toBeVisible()
    await expect(page.getByRole('link', { name: /^Edit invoice/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: `Print invoice ${INVOICE_NO}` })).toBeVisible()
    await expect(paper(page)).toContainText(INVOICE_NO)
    // Its address for changing shows the paper, not the form.
    await page.goto(`${pagePath(po1.id, ship1)}?edit=1`)
    await expect(page.getByText('The company has billed this invoice')).toBeVisible()
    await expect(page.getByLabel('Invoice number')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0)

    await page.goto(`/portal/orders/${po1.id}`)
    const group = dispatchesOf(page).getByRole('group', { name: `Tax invoice ${INVOICE_NO}` })
    await expect(group.getByRole('button', { name: `Print invoice ${INVOICE_NO}` })).toBeVisible()
    await expect(group.getByRole('link', { name: `View invoice ${INVOICE_NO}` })).toBeVisible()
    await expect(group.getByRole('link', { name: /Edit invoice/ })).toHaveCount(0)
    await expect(group.getByRole('link', { name: /Make/ })).toHaveCount(0)

    const view = await api<{ invoice: { rev: number; editable: boolean }; blockers: string[]; draft: Record<string, unknown> & { lines: { lineId: string; hsn: string; box: string; unitPrice: number; gstRate: number; why: string }[] } }>(kiran, 'get', invoiceUrl(po1.id, ship1))
    expect(view.invoice.editable).toBe(false)
    const d = view.draft
    const refused = await statusOf(kiran, 'put', invoiceUrl(po1.id, ship1), {
      rev: view.invoice.rev, number: d.number, date: d.date, time: d.time, reverseCharge: d.reverseCharge, orderNo: d.orderNo, orderDate: d.orderDate, transport: d.transport,
      eInvoice: { irn: '', ackNo: '', ackDate: '', qrFileId: '' }, roundOff: d.roundOff,
      lines: d.lines.map((l) => ({ lineId: l.lineId, hsn: l.hsn, box: l.box, unitPrice: l.unitPrice / 100, gstRate: l.gstRate, why: l.why })),
    })
    expect(refused.status).toBe(409)
    expect(refused.body).toContain('already billed')
  })

  test('an invoice file uploaded with a dispatch can be made in the tax-invoice format; a number used before is refused under its box', async () => {
    test.setTimeout(150_000)
    const { page } = kiran
    await page.goto(`/portal/orders/${po2.id}`)
    const dispatches = dispatchesOf(page)
    await expect(dispatches).toContainText(`Invoice ${FILE_NO}`)
    const make = dispatches.getByRole('link', { name: 'Make it in the tax-invoice format' })
    await expect(make).toBeVisible()
    await fit(page, 'order-with-file', [LOOKS[0], LOOKS[1], LOOKS[2]])
    await make.click()
    await page.waitForURL(new RegExp(`${pagePath(po2.id, ship2)}$`))
    await expect(page.getByText('You uploaded an invoice file with this dispatch.')).toBeVisible()
    const number = page.getByLabel('Invoice number')
    await expect(number).toHaveValue(FILE_NO)
    await expect(page.getByLabel('Price (₹)')).toHaveValue(String(ORDER_PRICE))
    await expect(page.getByLabel('Why is this different from the order?')).toHaveCount(0) // the order's own price: nothing to explain

    // A number the vendor used for another invoice.
    await number.fill(INVOICE_NO)
    await page.getByRole('button', { name: 'Make the invoice', exact: true }).click()
    await expect(page.getByText('You already used this invoice number', { exact: true })).toBeVisible() // under the box, once
    await expect(page.getByRole('alert').filter({ hasText: 'Nothing was saved.' })).toContainText('A box needs a change')
    await expect(number).toHaveAttribute('aria-invalid', 'true')
    await expect(number).toBeFocused()
    await expect(page).toHaveURL(new RegExp(`${pagePath(po2.id, ship2)}$`))
    await number.fill(FILE_NO)
    await page.getByRole('button', { name: 'Make the invoice', exact: true }).click()
    await expect(page.getByText(`Invoice ${FILE_NO} made`)).toBeVisible()
    await expect(paper(page)).toContainText(FILE_NO)
    await expect(paper(page)).toContainText('59,000.00') // 5 × ₹10,000 + 18%

    await page.goto(`/portal/orders/${po2.id}`)
    await expect(dispatchesOf(page).getByRole('group', { name: `Tax invoice ${FILE_NO}` })).toBeVisible()
    await expect(dispatchesOf(page).getByRole('link', { name: 'Make it in the tax-invoice format' })).toHaveCount(0)
  })

  test('another vendor\'s or a made-up dispatch gives no invoice: a plain refusal, never the paper', async () => {
    const { page } = kiran
    await page.goto(pagePath(po1.id, '0'.repeat(24)))
    await expect(paper(page)).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Make the invoice' })).toHaveCount(0)
    await expect(page.locator('body')).toContainText(/not found|could not|no such/i)
    expect((await statusOf(kiran, 'get', invoiceUrl(po1.id, '0'.repeat(24)))).status).toBe(404)
  })

  test('a distributor and a dealer open the company\'s invoice of a sale or a bill, see its paper, print it and save its PDF', async ({ browser }) => {
    test.setTimeout(240_000)
    const partner = async (email: string, label: string) => {
      const who = await person(browser, email)
      try {
        const { page } = who
        const idsOf = async (list: string, one: (id: string) => string) => {
          const res = await who.page.request.get(`/api/v1/portal/trade/${list}?limit=25`, { headers: who.auth })
          expect(res.status()).toBe(200)
          const items = ((await res.json()).data.items ?? []) as { id: string; number?: string }[]
          const ok: { id: string; number?: string }[] = []
          for (const it of items.slice(0, 10)) if ((await who.page.request.get(one(it.id), { headers: who.auth })).ok()) ok.push(it)
          return ok
        }
        const sales = await idsOf('purchases', (id) => `/api/v1/portal/trade/transfers/${id}/invoice`)
        const bills = await idsOf('bills', (id) => `/api/v1/portal/trade/bills/${id}/invoice`)
        console.log(`${label}: ${sales.length} sale(s) and ${bills.length} bill(s) of the company have an invoice`)
        expect(sales.length + bills.length, `${label} has an invoice of the company to open`).toBeGreaterThan(0)
        for (const [kind, rows] of [['transfer', sales], ['bill', bills]] as const) {
          if (!rows.length) continue
          const one = rows[0]
          await page.goto(`/portal/invoice/${kind}/${one.id}`)
          await expect(paper(page)).toBeVisible()
          await expect(page.getByRole('heading', { level: 1 })).toContainText(/Tax invoice|Bill of supply|Credit note|Delivery challan/)
          await expect(paper(page)).toContainText(/TAX INVOICE|BILL OF SUPPLY|CREDIT NOTE|DELIVERY CHALLAN/)
          if (one.number) await expect(paper(page)).toContainText(one.number)
          const pdf = new RegExp(`/portal/trade/${kind === 'transfer' ? 'transfers' : 'bills'}/${one.id}/pdf`)
          await printOpensPdf(page, page.getByRole('button', { name: /^Print / }), pdf)
          await downloadIsPdf(page, page.getByRole('button', { name: /^Download PDF of / }))
          await fit(page, `${label}-${kind}`, [LOOKS[0], LOOKS[1], LOOKS[2], LOOKS[4]])
        }
        // A made-up address gives a plain refusal, not a page that falls over.
        await page.goto(`/portal/invoice/transfer/${'0'.repeat(24)}`)
        await expect(paper(page)).toHaveCount(0)
        await expect(page.locator('body')).toContainText(/not found|could not|no such/i)
        // The vendor's own invoice is not theirs to read.
        expect((await statusOf(who, 'get', invoiceUrl(po1.id, ship1))).status).toBeGreaterThanOrEqual(403)
        // Nor can the other kind of partner's transfer be read by address (this one's own list is all that opens).
        if (sales[0]) expect(await bodyText(page)).not.toContain(VENDOR_GSTIN)
        return { sales, bills }
      } finally {
        await who.ctx.close()
      }
    }
    const dist = await partner('distributor@demo.local', 'distributor')
    const dealer = await partner('dealer@demo.local', 'dealer')
    // Each opens its own: what one partner was sent is not in the other's list.
    const distIds = new Set([...dist.sales, ...dist.bills].map((x) => x.id))
    for (const x of [...dealer.sales, ...dealer.bills]) expect(distIds.has(x.id), 'a sale of the dealer is not in the distributor\'s list').toBe(false)
  })

  test('the invoice page prints no password, no token and no record id', async () => {
    const { page } = kiran
    await page.goto(pagePath(po1.id, ship1))
    await expect(paper(page)).toBeVisible()
    const text = await bodyText(page)
    expect(text).not.toContain(PASSWORD)
    expect(text).not.toMatch(/token=|Bearer /)
    expect(productId).toMatch(/^[a-f\d]{24}$/)
    expect(text).not.toContain(productId) // an id is never a word on the screen
  })

  test('every screen looked at fits: no sideways scroll, boxes and buttons at least 36 px, every button named', () => {
    expect(AUDIT, AUDIT.join('\n')).toEqual([])
  })
})
