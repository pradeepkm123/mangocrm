import type { Locator, Page, Route, TestInfo } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * A proforma invoice and a quotation print as the company's own price sheet: one thick frame, regular type, the company name, registered
 * office, GST number and the title in rows, no band of phone and e-mail, the company's own Declaration. Made-up data only (a made-up company
 * name, phone and e-mail on the demo company, made-up customers and goods). The Super Admin:
 *  - types a Declaration in Billing > Settings: a proforma prints it as typed, line for line, with no phone and e-mail band although the company
 *    has a phone number and an e-mail address, in regular weight inside a thick frame; emptied, the standard sentence is printed again;
 *  - sees a quotation with its valid-until row and its own standard sentence;
 *  - clears the company phone in Settings > Business & GST details and it stays cleared after a reload, and the e-mail keeps the case it was typed in;
 *  - on a phone: the sheet scrolls inside its own box, the page does not scroll sideways.
 * Three sign-ins on the seeded demo; it puts the company's details and settings back as it found them.
 */
test.describe.configure({ mode: 'serial' })

const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//
const noFonts = (r: Route) => r.fulfill({ status: 200, contentType: 'text/css', body: '' })

test.beforeEach(async ({ page }) => {
  // The machines these runs are made on stall for about ten seconds at times: room for that.
  test.setTimeout(300_000)
  // The month-end backup reminder opens a dialog over an admin's page in the first days of a month.
  await page.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  await page.route(FONTS, noFonts)
})

/** A page is there once its HTML is (the boxes wait for their own content); the load event also waits for every picture and font. */
const go = (page: Page, url: string) => page.goto(url, { waitUntil: 'domcontentloaded' })

/** The screen (or one box of it) kept as a picture with the test's results, to look at. */
async function shoot(page: Page, info: TestInfo, name: string, of?: Locator) {
  await info.attach(name, { body: await (of ?? page).screenshot(), contentType: 'image/png' })
}

/** Signs in as the Super Admin and returns the headers for the API calls that set a test up. */
async function asAdmin(page: Page) {
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 90_000 })
  await signIn(page, 'admin@demo.local')
  return { headers: { authorization: (await authed).headers().authorization } }
}
type Auth = Awaited<ReturnType<typeof asAdmin>>

const api = async <T>(page: Page, h: Auth, method: 'get' | 'post' | 'patch' | 'put', url: string, data?: unknown) => {
  const res = await page.request[method](`/api/v1${url}`, { ...h, data })
  expect(res.ok(), `${method} ${url}: ${await res.text()}`).toBe(true)
  return (await res.json()).data as T
}

const COMPANY = 'Proforma Look Traders Pvt Ltd'
const PHONE = '+91 90000 12345'
const EMAIL = 'Accounts@ProformaLook.example'
const TYPED = 'Goods are sold as seen.\nNo returns after seven days.'
const STANDARD = {
  proforma: 'We declare that this proforma invoice shows the actual price of the goods described and that all particulars are true and correct.',
  quotation: 'We declare that this quotation shows the actual price of the goods described and that all particulars are true and correct.',
}

type Org = { legalName?: string; address?: string; phone?: string; email?: string }
type Billing = { declaration?: string }
/** The company details and billing settings this spec changes, as they are now, to put back. */
const orgNow = async (page: Page, h: Auth) => (await api<{ settings: Org }>(page, h, 'get', '/settings/organization')).settings
const putBackOrg = (page: Page, h: Auth, was: Org) => api(page, h, 'patch', '/settings/organization', { legalName: was.legalName || '', address: was.address || '', phone: was.phone || '', email: was.email || '' })
const putBackDeclaration = (page: Page, h: Auth, was: Billing) => api(page, h, 'put', '/billing/settings', { declaration: was.declaration || '' })

/** A made-up customer and a proforma and a quotation made for it; returns their ids. */
async function madeUpDocs(page: Page, h: Auth, stamp: number) {
  const customer = await api<{ id: string }>(page, h, 'post', '/customers', {
    name: `Look Test Buyer ${stamp}`, phone: `9${String(stamp).slice(-9)}`, state: 'Rajasthan', address: '22 Sample Road\nTestville, Rajasthan 313205',
  })
  const items = [{ name: 'Sample dome camera', hsn: '85258900', qty: 2, unit: 'nos', unitPrice: 1500, gstRate: 18 }]
  const proforma = await api<{ id: string }>(page, h, 'post', '/billing/docs', { type: 'proforma', customerId: customer.id, items, terms: 'Payment in advance.' })
  const quotation = await api<{ id: string }>(page, h, 'post', '/billing/docs', { type: 'quotation', customerId: customer.id, items, validUntil: '2027-03-31' })
  return { proforma: proforma.id, quotation: quotation.id, buyer: `Look Test Buyer ${stamp}` }
}

let docs = { proforma: '', quotation: '', buyer: '' }

test('a Declaration typed in Billing > Settings is printed as typed on a proforma, with no phone and e-mail band, in one regular weight inside a thick frame', async ({ page, problems }, info) => {
  void problems
  const h = await asAdmin(page)
  const was = { org: await orgNow(page, h), billing: await api<Billing>(page, h, 'get', '/billing/settings') }
  try {
    // The company has a phone number and an e-mail address: the old sheet printed both in a band of their own.
    await api(page, h, 'patch', '/settings/organization', { legalName: COMPANY, phone: PHONE, email: EMAIL })
    await api(page, h, 'put', '/billing/settings', { declaration: '' })
    docs = await madeUpDocs(page, h, Date.now())

    // Billing > Settings: the box says what it does, and what is typed in it is kept.
    await go(page, '/billing?tab=settings')
    const box = page.getByLabel('Declaration on quotations and proformas')
    await expect(box).toBeVisible()
    await expect(box).toHaveAccessibleDescription('Printed under Declaration on quotations and proformas. Leave empty to use the standard sentence.')
    await expect(box).toHaveValue('')
    await box.fill(TYPED)
    await page.getByRole('button', { name: 'Save billing settings' }).click()
    await expect(page.getByText('Billing settings saved').last()).toBeVisible()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByLabel('Declaration on quotations and proformas')).toHaveValue(TYPED)

    // The proforma: the company's own sheet, the declaration as typed, nothing of the company's phone and e-mail.
    await go(page, `/billing/${docs.proforma}`)
    const sheet = page.locator('article').filter({ hasText: 'Bill To Address:' })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('heading', { name: COMPANY })).toBeVisible()
    for (const label of ['PROFORMA INVOICE', 'Bill To Address:', 'Ship To Address/ Delivery Address:', 'PI NUMBER', 'PI DATE', 'SNO', 'DESCRIPTION OF GOODS', 'Unit price', 'TAXABLE', 'Total Amount', 'Declaration']) {
      await expect(sheet.getByText(label, { exact: true }).first(), label).toBeVisible()
    }
    await expect(sheet.getByText(/Authorised Signatory$/)).toBeVisible() // "<signatory's name> · Authorised Signatory" when the company has one
    await expect(sheet.getByText(docs.buyer).first()).toBeVisible()
    await expect(sheet.getByText('Sample dome camera')).toBeVisible()
    await expect(sheet.getByText('Payment in advance.')).toBeVisible()
    await expect(sheet.getByText(/^TOTAL : .+ only$/)).toBeVisible()
    await expect(sheet.getByText('Goods are sold as seen.')).toBeVisible()
    await expect(sheet.getByText('No returns after seven days.')).toBeVisible()
    await expect(sheet).not.toContainText(STANDARD.proforma)
    await expect(sheet).not.toContainText(/Phone:|E-Mail:/)
    await expect(sheet).not.toContainText(PHONE)
    await expect(sheet).not.toContainText(EMAIL)
    // One regular weight (nothing bold) inside a frame that is visibly thick.
    await expect(sheet.getByRole('heading', { name: COMPANY })).toHaveCSS('font-weight', '400')
    const weights = await sheet.locator('div[style*="container-type"] *').evaluateAll((els) => [...new Set(els.map((e) => getComputedStyle(e).fontWeight))])
    expect(weights).toEqual(['400'])
    const frame = sheet.locator('div[style*="container-type"] > div')
    expect((await frame.evaluate((e) => parseFloat(getComputedStyle(e).borderTopWidth)))).toBeGreaterThanOrEqual(2)
    await shoot(page, info, 'proforma-sheet', sheet)

    // Emptied in Settings, the standard sentence is printed again.
    await go(page, '/billing?tab=settings')
    await page.getByLabel('Declaration on quotations and proformas').fill('')
    await page.getByRole('button', { name: 'Save billing settings' }).click()
    await expect(page.getByText('Billing settings saved').last()).toBeVisible()
    await go(page, `/billing/${docs.proforma}`)
    await expect(sheet.getByText(STANDARD.proforma)).toBeVisible()
    await expect(sheet).not.toContainText('Goods are sold as seen.')

    // The quotation: its own title and labels, the valid-until row, its own standard sentence.
    await go(page, `/billing/${docs.quotation}`)
    await expect(sheet).toBeVisible()
    for (const label of ['QUOTATION', 'QUOTATION NUMBER', 'QUOTATION DATE', 'VALID UNTIL', '31/03/2027']) await expect(sheet.getByText(label, { exact: true }).first(), label).toBeVisible()
    await expect(sheet.getByText(STANDARD.quotation)).toBeVisible()
    await expect(sheet.getByText('PROFORMA INVOICE')).toHaveCount(0)
    await expect(sheet).not.toContainText(/Phone:|E-Mail:/)
    await shoot(page, info, 'quotation-sheet', sheet)
  } finally {
    await putBackDeclaration(page, h, was.billing)
    await putBackOrg(page, h, was.org)
  }
})

test('the company phone cleared in Settings stays cleared after a reload, and the e-mail keeps the case it was typed in', async ({ page, problems }) => {
  void problems
  const h = await asAdmin(page)
  const was = await orgNow(page, h)
  try {
    await api(page, h, 'patch', '/settings/organization', { phone: PHONE, email: 'someone@proformalook.example' })
    await go(page, '/settings')
    const phone = page.getByLabel('Phone', { exact: true })
    const email = page.getByLabel('Email', { exact: true })
    await expect(phone).toHaveValue(PHONE)
    await phone.fill('')
    await email.fill(EMAIL)
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/v1/settings/organization') && r.request().method() === 'PATCH')
    await page.getByRole('button', { name: 'Save settings' }).click()
    expect((await saved).ok()).toBe(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByLabel('Phone', { exact: true })).toHaveValue('')
    await expect(page.getByLabel('Email', { exact: true })).toHaveValue(EMAIL)
    const kept = await orgNow(page, h)
    expect(kept.phone || '').toBe('')
    expect(kept.email).toBe(EMAIL)
  } finally {
    await putBackOrg(page, h, was)
  }
})

test('on a phone the price sheet scrolls inside its own box and the page does not scroll sideways', async ({ page, problems }, info) => {
  void problems
  await page.setViewportSize({ width: 390, height: 844 })
  const h = await asAdmin(page)
  const was = await orgNow(page, h)
  try {
    await api(page, h, 'patch', '/settings/organization', { legalName: COMPANY })
    await go(page, `/billing/${docs.proforma}`)
    const sheet = page.locator('article').filter({ hasText: 'Bill To Address:' })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByText('PROFORMA INVOICE', { exact: true })).toBeVisible()
    const box = sheet.locator('div.overflow-x-auto')
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
    expect(fits, 'the page itself must not scroll sideways').toBe(true)
    const [scrollWidth, clientWidth] = await box.evaluate((e) => [e.scrollWidth, e.clientWidth])
    expect(scrollWidth).toBeGreaterThan(clientWidth) // the sheet keeps its shape and scrolls inside its box
    // Touch screens hide scrollbars: a visible line says so, and the box can be reached and moved with the keyboard.
    await expect(sheet.getByText(/sideways/i).first()).toBeVisible()
    await expect(box).toHaveAttribute('tabindex', '0')
    await shoot(page, info, 'proforma-phone')
  } finally {
    await putBackOrg(page, h, was)
  }
})

test('on a phone with the keyboard up, the Save bar leaves the Declaration box tappable', async ({ page, problems }, info) => {
  void problems
  // A short screen stands for a phone whose keyboard is open: the floating "Save billing settings" bar is then over the box being typed in.
  await page.setViewportSize({ width: 390, height: 330 })
  await asAdmin(page)
  await go(page, '/billing?tab=settings')
  const box = page.getByLabel('Declaration on quotations and proformas')
  await box.focus()
  await expect(box).toBeFocused()
  const hits = await box.evaluate((el) => {
    const r = el.getBoundingClientRect()
    // Three points down the box, a third of the way in (the Save button is at the right, the round help buttons at the corners): each must be the box itself, not the empty band of the bar.
    return [0.2, 0.5, 0.8].map((f) => {
      const at = document.elementFromPoint(r.left + r.width * 0.3, Math.min(window.innerHeight - 1, r.top + r.height * f))
      return at === el ? 'box' : `${at?.tagName}.${(at as HTMLElement | null)?.className.toString().slice(0, 40)}`
    })
  })
  expect(hits).toEqual(['box', 'box', 'box'])
  await shoot(page, info, 'declaration-keyboard-up')
})

test('markup typed in the Declaration is shown as plain text, never run', async ({ page, problems }) => {
  void problems
  const h = await asAdmin(page)
  const was = await api<Billing>(page, h, 'get', '/billing/settings')
  const MARKUP = '<script>window.__declared = 1</script><b>Bold?</b> & more'
  try {
    await api(page, h, 'put', '/billing/settings', { declaration: MARKUP })
    await go(page, `/billing/${docs.proforma}`)
    const sheet = page.locator('article').filter({ hasText: 'Bill To Address:' })
    await expect(sheet.getByText(MARKUP)).toBeVisible()
    expect(await sheet.locator('script, b').count()).toBe(0)
    expect(await page.evaluate(() => (window as unknown as { __declared?: number }).__declared)).toBeUndefined()
    // Too long is refused by the server, plainly, and the setting keeps what it had.
    const long = await page.request.put('/api/v1/billing/settings', { ...h, data: { declaration: 'x'.repeat(1001) } })
    expect(long.status()).toBe(422)
    expect((await api<Billing>(page, h, 'get', '/billing/settings')).declaration).toBe(MARKUP)
  } finally {
    await putBackDeclaration(page, h, was)
  }
})

test('clearing the GSTIN and the address in Settings takes their rows off the sheet (the PDF is still made)', async ({ page, problems }) => {
  void problems
  const h = await asAdmin(page)
  const was = (await api<{ settings: Org & { gstin?: string } }>(page, h, 'get', '/settings/organization')).settings
  try {
    await api(page, h, 'patch', '/settings/organization', { legalName: COMPANY, address: '1 Sample Street\nTestville', gstin: '33ABCDE1234F1Z5' })
    const sheet = page.locator('article').filter({ hasText: 'Bill To Address:' })
    await go(page, `/billing/${docs.proforma}`)
    await expect(sheet.getByText('GST NO- 33ABCDE1234F1Z5')).toBeVisible()
    await expect(sheet.getByText(/^Reg Off: 1 Sample Street/)).toBeVisible()
    await expect(sheet.getByText(/Company's PAN No: ABCDE1234F/)).toBeVisible()
    await go(page, '/settings')
    await page.getByLabel('GSTIN', { exact: true }).fill('')
    await page.getByLabel('Address', { exact: true }).fill('')
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/v1/settings/organization') && r.request().method() === 'PATCH')
    await page.getByRole('button', { name: 'Save settings' }).click()
    expect((await saved).ok()).toBe(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByLabel('GSTIN', { exact: true })).toHaveValue('')
    await expect(page.getByLabel('Address', { exact: true })).toHaveValue('')
    await go(page, `/billing/${docs.proforma}`)
    await expect(sheet.getByRole('heading', { name: COMPANY })).toBeVisible()
    await expect(sheet.getByText('PROFORMA INVOICE', { exact: true })).toBeVisible()
    await expect(sheet).not.toContainText('GST NO-')
    await expect(sheet).not.toContainText('Reg Off:')
    await expect(sheet).not.toContainText(/PAN No/)
    // The PDF is still made (its lines are checked in the backend test of the price sheet).
    const pdf = await page.request.get(`/api/v1/billing/docs/${docs.proforma}/pdf?template=gst`, h)
    expect(pdf.ok()).toBe(true)
    expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-')
  } finally {
    await api(page, h, 'patch', '/settings/organization', { legalName: was.legalName || '', address: was.address || '', gstin: was.gstin || '' })
  }
})
