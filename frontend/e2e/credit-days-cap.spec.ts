import type { Locator, Page, Route } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * Nobody is given more than 30 days to pay (the owner's rule). Every box that takes credit days stops at 30 as it is typed and says "Up to 30 days"
 * beside it; the terms dialogs say the other side is reminded before each bill falls due; an invoice's due date is at most 30 days after the
 * invoice date (the calendar stops there, a longer date typed by hand is refused by the server in its own words, and what was typed is never
 * changed for the person). The Super Admin's screens (customer, vendor and distributor-to-dealer terms, Billing settings, the invoice editor, the
 * forms that take days), then a distributor's and a vendor's portal, then the terms dialogs on a phone. Runs on the seeded demo: eleven sign-ins.
 */

test.describe.configure({ mode: 'serial' })

/** A page's load waits for the web fonts from Google; a slow road to them is not what this spec is about (the other specs do the same). */
const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//
const noFonts = (r: Route) => r.fulfill({ status: 200, contentType: 'text/css', body: '' })

test.beforeEach(async ({ page }) => {
  // The machines these runs are made on stall for about ten seconds at times, and every page here is a sign-in and a few page loads: room for that.
  test.setTimeout(300_000)
  // The month-end backup reminder opens a dialog over an admin's page in the first days of a month.
  await page.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  await page.route(FONTS, noFonts)
})

const UP_TO = 'Up to 30 days'
const REMINDED_PARTNER = 'A distributor or a dealer is reminded before each bill falls due.'
const REMINDED_TEAM = 'Your team is reminded before each supplier bill falls due, when the rule “Supplier bill due” in Mango AI is on.'

/** A calendar day (YYYY-MM-DD), n days on. */
const plus = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
/** Today in India: the day a new document starts on. */
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

/** Signs in as the Super Admin and returns the headers for the API calls that set a test up. */
async function asAdmin(page: Page) {
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 90_000 })
  await signIn(page, 'admin@demo.local')
  return { headers: { authorization: (await authed).headers().authorization } }
}

/** More than 30 typed is 30 in the box at once (key by key, as a person types, and pasted whole), and "Up to 30 days" stands beside it. */
async function stopsAtThirty(box: Locator, scope: Locator) {
  await box.fill('')
  await box.pressSequentially('45')
  await expect(box).toHaveValue('30')
  await box.fill('99')
  await expect(box).toHaveValue('30')
  await expect(scope.getByText(UP_TO)).toBeVisible()
}

/** What each kind of account says under its name. */
const SUBTITLE = { 'Company → partners': 'Company → partner', 'Distributors → dealers': 'Distributor → dealer', 'Vendors → company': 'Vendor → company' }

async function openAccounts(page: Page, kind: keyof typeof SUBTITLE) {
  await page.goto('/finance?tab=accounts')
  await expect(page.getByRole('heading', { name: 'Finance & Credit' })).toBeVisible()
  await page.getByRole('radio', { name: kind }).click()
  // The list keeps the old rows until the new ones come: wait until every row is of this kind.
  await expect(page.locator('tbody tr', { hasNotText: SUBTITLE[kind] })).toHaveCount(0)
  await expect(page.locator('tbody tr').first()).toBeVisible()
}

/** The name in a pencil's label: "Change the terms of Ram" → "Ram". */
async function nameOf(pencil: Locator) {
  return ((await pencil.first().getAttribute('aria-label')) || '').replace(/^Change the terms of /, '')
}

test('a customer’s billing terms: the days stop at 30, save as 30, and the server refuses more', async ({ page, problems }) => {
  const h = await asAdmin(page)
  const stamp = Date.now()
  const name = `Cap Terms ${stamp}`
  const cust = (await (await page.request.post('/api/v1/customers', { ...h, data: { name, phone: `9${String(stamp).slice(-9)}` } })).json()).data as { id: string }
  try {
    await page.goto('/billing?tab=customers')
    await page.getByPlaceholder('Search name, phone, GSTIN…').fill(name)
    const loaded = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === `/api/v1/billing/customers/${cust.id}/profile`)
    await page.getByRole('row', { name: new RegExp(name) }).getByRole('button', { name: 'Terms' }).click()
    await loaded
    const dlg = page.getByRole('dialog', { name: `Billing terms · ${name}` })
    await stopsAtThirty(dlg.getByLabel('Credit days'), dlg)
    // A plain customer is not reminded (only a distributor or a dealer is), so the dialog does not say it is.
    await expect(dlg.getByText(/reminded/i)).toHaveCount(0)
    await dlg.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Billing terms saved')).toBeVisible()
    // Saved as 30, not only shown as 30.
    const profile = `/api/v1/billing/customers/${cust.id}/profile`
    expect((await (await page.request.get(profile, h)).json()).data.creditDays).toBe(30)
    // The screen cannot send more, but the server holds the line on its own, with its own words.
    const refused = await page.request.put(profile, { ...h, data: { creditDays: 31 } })
    expect(refused.status()).toBe(422)
    expect(JSON.stringify(await refused.json())).toContain('Credit days can be 30 at most.')
    expect((await (await page.request.get(profile, h)).json()).data.creditDays).toBe(30)
  } finally {
    await page.request.delete(`/api/v1/customers/${cust.id}`, h)
  }
  expect(problems).toEqual([])
})

test('a vendor’s days to pay: the box stops at 30, the team is told it is reminded, and 30 is saved', async ({ page, problems }) => {
  await signIn(page, 'admin@demo.local')
  await openAccounts(page, 'Vendors → company')
  const free = page.locator('tbody tr').filter({ hasNotText: 'decides its limit' }).first()
  const name = await nameOf(free.getByRole('button', { name: /^Change the terms of / }))
  await free.getByRole('button', { name: /^Change the terms of / }).click()
  const dlg = page.getByRole('dialog', { name: `Credit terms · ${name}` })
  await expect(dlg.getByLabel('Credit limit (₹)')).toBeEnabled()
  await stopsAtThirty(dlg.getByLabel('Days to pay'), dlg)
  await expect(dlg.getByText(REMINDED_TEAM)).toBeVisible()
  // Save waits for a change from what the vendor has: the limit changes too, so it is on whatever the days were.
  const limit = dlg.getByLabel('Credit limit (₹)')
  await limit.fill((await limit.inputValue()) === '654321' ? '654322' : '654321')
  await dlg.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText(`Credit terms of ${name} saved`)).toBeVisible()
  await expect(page.locator('tbody tr', { hasText: name })).toContainText('30 days to pay')
  await page.reload()
  await expect(page.locator('tbody tr', { hasText: name })).toContainText('30 days to pay')
  expect(problems).toEqual([])
})

test('a distributor’s credit to a dealer: the days stop at 30, the dealer is told it is reminded, and 30 is saved', async ({ page, problems }) => {
  await signIn(page, 'admin@demo.local')
  await openAccounts(page, 'Distributors → dealers')
  const row = page.locator('tbody tr').first()
  await row.getByRole('button', { name: /^Change the terms of / }).click()
  const dlg = page.getByRole('dialog', { name: /^Credit terms · .* → / })
  await stopsAtThirty(dlg.getByLabel('Days to pay'), dlg)
  await expect(dlg.getByText(REMINDED_PARTNER)).toBeVisible()
  // Save waits for a change from the link's terms: the limit changes too.
  const limit = dlg.getByLabel('Credit limit (₹)')
  await limit.fill((await limit.inputValue()) === '345678' ? '345679' : '345678')
  await dlg.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText(/^(Credit terms )?saved$/i)).toBeVisible()
  await expect(page.locator('tbody tr').first()).toContainText('30 days to pay')
  expect(problems).toEqual([])
})

test('Billing settings: the default credit days stop at 30 and are saved as 30', async ({ page, problems }) => {
  const h = await asAdmin(page)
  await page.goto('/billing?tab=settings')
  const days = page.getByLabel('Default credit days')
  await expect(days).toBeVisible()
  const was = await days.inputValue()
  await stopsAtThirty(days, page.locator('main'))
  await page.getByRole('button', { name: 'Save billing settings' }).click()
  await expect(page.getByText('Billing settings saved')).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Default credit days')).toHaveValue('30')
  // The server holds the line on its own too.
  const refused = await page.request.put('/api/v1/billing/settings', { ...h, data: { credit: { defaultDays: 31 } } })
  expect(refused.status()).toBe(422)
  expect(JSON.stringify(await refused.json())).toContain('Credit days can be 30 at most.')
  // Put back what the company had.
  if (was !== '30') {
    await page.getByLabel('Default credit days').fill(was)
    await page.getByRole('button', { name: 'Save billing settings' }).click()
    await expect(page.getByText('Billing settings saved').last()).toBeVisible()
  }
  expect(problems).toEqual([])
})

test('an invoice’s due date is at most 30 days after the invoice date, and a longer one typed by hand is refused, not changed', async ({ page }) => {
  // A refused save is a 422 the browser logs as an error on purpose: only a script error or a 5xx is a problem here.
  const bad: string[] = []
  page.on('pageerror', (e) => bad.push(`pageerror: ${e.message}`))
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) bad.push(`http ${r.status()} ${r.url()}`) })
  const h = await asAdmin(page)
  const stamp = Date.now()
  const name = `Cap Invoice ${stamp}`
  const cust = (await (await page.request.post('/api/v1/customers', { ...h, data: { name, phone: `9${String(stamp).slice(-9)}` } })).json()).data as { id: string }
  await page.goto(`/billing/new?type=invoice&customer=${cust.id}`)
  await expect(page.getByText(name).first()).toBeVisible()
  await page.getByRole('button', { name: 'Type a line' }).click()
  await page.getByLabel('Item 1', { exact: true }).fill('Cap check item')
  await page.getByLabel('Rate of item 1', { exact: true }).fill('500')
  const date = page.getByLabel('Invoice date', { exact: true })
  const due = page.getByLabel('Due date', { exact: true })
  const first = await date.inputValue()
  expect(first).toBe(today())

  // The calendar starts on the invoice date and stops 30 days after it.
  await expect(due).toHaveAttribute('min', first)
  await expect(due).toHaveAttribute('max', plus(first, 30))
  await expect(page.getByText('At most 30 days after the invoice date')).toBeVisible()
  // The limit follows the invoice date; a due date already typed stays as it was.
  await due.fill(plus(first, 10))
  await date.fill(plus(first, 2))
  await expect(due).toHaveAttribute('max', plus(first, 32))
  await expect(due).toHaveValue(plus(first, 10))
  await date.fill(first)
  await expect(due).toHaveAttribute('max', plus(first, 30))
  await expect(due).toHaveValue(plus(first, 10))

  // A date typed by hand past the limit (the calendar does not offer it) is refused by the server in its own words, and stays as it was typed.
  await due.fill(plus(first, 31))
  await page.getByRole('button', { name: 'Save', exact: true }).first().click()
  const words = 'The due date can be at most 30 days after the invoice date.'
  const refusal = page.getByRole('alert').filter({ hasText: words }).first()
  await expect(refusal).toBeVisible()
  await expect(due).toHaveValue(plus(first, 31))
  await expect(page).toHaveURL(/\/billing\/new/)
  const made = await (await page.request.get(`/api/v1/billing/docs?customerId=${cust.id}&type=invoice`, h)).json()
  expect(made.meta.total, 'the refused invoice was not made').toBe(0)

  // The limit itself is fine: the 30 days button, and it saves with that date.
  await page.getByRole('group', { name: 'Due in' }).getByRole('button', { name: '30 days' }).click()
  await expect(due).toHaveValue(plus(first, 30))
  await expect(refusal).toBeHidden()
  await page.getByRole('button', { name: 'Save', exact: true }).first().click()
  await expect(page).toHaveURL(/\/billing\/[a-f\d]{24}$/)
  const saved = (await (await page.request.get(`/api/v1/billing/docs/${page.url().split('/').pop()}`, h)).json()).data as { dueDate: string }
  expect(saved.dueDate.slice(0, 10)).toBe(plus(first, 30))
  expect(bad).toEqual([])
})

test('the new customer, new vendor and new purchase order forms stop the days at 30 too', async ({ page, problems }) => {
  await signIn(page, 'admin@demo.local')
  // Create new › Customer: "Credit period (days)".
  await page.goto('/billing?tab=customers&add=1')
  const customer = page.getByRole('dialog', { name: 'New customer' })
  await stopsAtThirty(customer.getByLabel('Credit period (days)'), customer)
  // Create new › Vendor: "Credit days".
  await page.goto('/billing?tab=vendors&add=1')
  const vendor = page.getByRole('dialog', { name: 'New vendor' })
  await stopsAtThirty(vendor.getByLabel('Credit days'), vendor)
  // Buying › Purchase orders › New purchase order: "Days to pay after the bill".
  await page.goto('/billing?tab=buying')
  await page.getByRole('radio', { name: 'Purchase orders' }).click()
  await page.getByRole('button', { name: 'New purchase order' }).first().click()
  const order = page.getByRole('dialog', { name: 'New purchase order' })
  await stopsAtThirty(order.getByLabel('Days to pay after the bill'), order)
  expect(problems).toEqual([])
})

test('Partners: a new link starts at 30 days and stops there, and Send stock’s pay-by date stops 30 days from today', async ({ page, problems }) => {
  await signIn(page, 'admin@demo.local')
  await page.goto('/partners?view=network')
  await page.getByRole('button', { name: 'Send stock' }).first().click()
  const send = page.getByRole('dialog', { name: 'Send stock to a partner' })
  const payBy = send.getByLabel('Pay by')
  await expect(payBy).toHaveAttribute('min', today())
  await expect(payBy).toHaveAttribute('max', plus(today(), 30))
  await expect(send.getByText('At most 30 days from today')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(send).toBeHidden()
  // A distributor's page: a dealer linked to it gets 30 days unless the company says otherwise.
  await page.getByRole('radio', { name: 'Distributors' }).click()
  // The list keeps the old rows until the new ones come: wait until every row is a distributor's.
  await expect(page.locator('tbody tr', { hasNotText: 'Distributor · ' })).toHaveCount(0)
  await page.locator('tbody tr').first().click()
  await page.getByRole('button', { name: 'Link a dealer' }).click()
  const link = page.getByRole('dialog', { name: /^A dealer .* supplies$/ })
  await expect(link.getByLabel('Days to pay')).toHaveValue('30')
  await stopsAtThirty(link.getByLabel('Days to pay'), link)
  await expect(link.getByText(REMINDED_PARTNER)).toBeVisible()
  expect(problems).toEqual([])
})

test('a distributor’s dealer terms and the add-a-dealer form stop the days at 30', async ({ page, problems }) => {
  await signIn(page, 'distributor@demo.local')
  await page.goto('/portal/selling?tab=dealers')
  const row = page.locator('tbody tr').filter({ has: page.getByRole('button', { name: 'Terms' }) }).first()
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Terms' }).click()
  const terms = page.getByRole('dialog', { name: /^Credit for / })
  await stopsAtThirty(terms.getByLabel('Days to pay'), terms)
  await expect(terms.getByText(REMINDED_PARTNER)).toBeVisible()
  await terms.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Credit terms saved')).toBeVisible()
  await expect(row.locator('td[data-label="Days"]')).toHaveText('30')
  // A new dealer starts at 30 days too, and the box stops there.
  await page.getByRole('button', { name: 'Add a dealer' }).click()
  const add = page.getByRole('dialog', { name: 'Add a dealer' })
  await add.getByLabel('Phone').fill(`9${String(Date.now()).slice(-9)}`)
  await add.getByRole('button', { name: 'Check' }).click()
  const days = add.getByLabel('Days to pay')
  await expect(days).toHaveValue('30')
  await stopsAtThirty(days, add)
  await expect(add.getByText(REMINDED_PARTNER)).toBeVisible()
  expect(problems).toEqual([])
})

test('a vendor’s quote: the days of credit stop at 30 and are sent as 30', async ({ page, browser, baseURL }) => {
  const h = await asAdmin(page)
  const stamp = Date.now()
  // The request for quotation goes to the demo vendor that has a portal login.
  const vendors = (await (await page.request.get('/api/v1/partners/vendors', h)).json()).data.items as { vendorId: string; activeLogins: number }[]
  const mine = vendors.find((v) => v.activeLogins > 0)
  expect(mine, 'the demo has a vendor with a portal login').toBeTruthy()
  const asked = (await (await page.request.post('/api/v1/procure/quotes', { ...h, data: { vendorIds: [mine!.vendorId], items: [{ name: `Cap check cable ${stamp}`, qty: 3 }] } })).json()).data as { id: string }[]
  const context = await browser.newContext({ baseURL })
  await context.route(FONTS, noFonts)
  try {
    const vendor = await context.newPage()
    await signIn(vendor, 'vendor@demo.local')
    await vendor.goto(`/portal/requests/${asked[0].id}`)
    await vendor.getByRole('button', { name: 'Send your quote' }).click()
    await vendor.getByLabel(`Your price for Cap check cable ${stamp}`).fill('250')
    await stopsAtThirty(vendor.getByLabel('Days of credit'), vendor.locator('main'))
    await vendor.getByRole('button', { name: 'Send quote', exact: true }).click()
    await expect(vendor.getByText('Quote sent')).toBeVisible()
    const answered = (await (await page.request.get(`/api/v1/procure/quotes?vendorId=${mine!.vendorId}`, h)).json()).data as { id: string; terms: string; creditDays: number }[]
    expect(answered.find((q) => q.id === asked[0].id)).toMatchObject({ terms: 'credit', creditDays: 30 })
  } finally {
    await context.close()
  }
})

/** The dialog sits inside the phone's screen and nothing in it runs past its edge. */
async function fitsPhone(dlg: Locator) {
  const box = await dlg.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const out = [...el.querySelectorAll<HTMLElement>('*')].filter((c) => { const b = c.getBoundingClientRect(); return b.width > 0 && b.height > 0 && (b.right > r.right + 1 || b.left < r.left - 1) })
    return { left: r.left, right: r.right, out: out.map((c) => `${c.tagName.toLowerCase()} “${(c.textContent || '').trim().slice(0, 30)}”`) }
  })
  expect(box.left, 'the dialog starts inside the screen').toBeGreaterThanOrEqual(0)
  expect(box.right, 'the dialog ends inside the screen').toBeLessThanOrEqual(390)
  expect(box.out, 'nothing in the dialog runs past its edge').toEqual([])
}

test('on a phone (390 px) the three terms dialogs and the due date fit the screen', async ({ page, problems }, testInfo) => {
  await signIn(page, 'admin@demo.local')
  await page.setViewportSize({ width: 390, height: 844 })
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}-390.png`) })

  await openAccounts(page, 'Company → partners')
  const partner = page.locator('tbody tr', { hasText: 'Company → partner · Distributor' }).first()
  const partnerName = await nameOf(partner.getByRole('button', { name: /^Change the terms of / }))
  await partner.getByRole('button', { name: /^Change the terms of / }).click()
  const billing = page.getByRole('dialog', { name: `Billing terms · ${partnerName}` })
  await expect(billing.getByText(REMINDED_PARTNER)).toBeVisible()
  await expect(billing.getByText(UP_TO)).toBeVisible()
  await fitsPhone(billing)
  await shot('terms-billing')
  await page.keyboard.press('Escape')
  await expect(billing).toBeHidden()

  await openAccounts(page, 'Vendors → company')
  const free = page.locator('tbody tr').filter({ hasNotText: 'decides its limit' }).first()
  const vendorName = await nameOf(free.getByRole('button', { name: /^Change the terms of / }))
  await free.getByRole('button', { name: /^Change the terms of / }).click()
  const vendor = page.getByRole('dialog', { name: `Credit terms · ${vendorName}` })
  await expect(vendor.getByText(REMINDED_TEAM)).toBeVisible()
  await expect(vendor.getByText(UP_TO)).toBeVisible()
  await fitsPhone(vendor)
  await shot('terms-vendor')
  await page.keyboard.press('Escape')
  await expect(vendor).toBeHidden()

  await openAccounts(page, 'Distributors → dealers')
  await page.locator('tbody tr').first().getByRole('button', { name: /^Change the terms of / }).click()
  const link = page.getByRole('dialog', { name: /^Credit terms · .* → / })
  await expect(link.getByText(REMINDED_PARTNER)).toBeVisible()
  await expect(link.getByText(UP_TO)).toBeVisible()
  await fitsPhone(link)
  await shot('terms-link')
  await page.keyboard.press('Escape')
  await expect(link).toBeHidden()

  // The invoice editor: the due date's words under the box, and nothing wider than the screen.
  await page.goto('/billing/new?type=invoice')
  const dates = page.getByText('Dates & reference')
  await dates.scrollIntoViewIfNeeded()
  await expect(page.getByText('At most 30 days after the invoice date')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the page is not wider than the phone').toBeLessThanOrEqual(390)
  // The quick due-date buttons (and Clear, once a date is typed) are tall enough for a thumb.
  const quick = page.getByRole('group', { name: 'Due in' })
  await quick.getByRole('button', { name: '30 days' }).click()
  await expect(quick.getByRole('button', { name: 'Clear' })).toBeVisible()
  for (const b of await quick.getByRole('button').all()) {
    const h = (await b.boundingBox())?.height ?? 0
    expect(h, `“${(await b.innerText()).trim()}” is at least 36 px tall on a phone`).toBeGreaterThanOrEqual(36)
  }
  await shot('invoice-dates')
  expect(problems).toEqual([])
})

test('a dialog with no box for the server’s refusal still says it in the server’s own words, not "check the highlighted fields"', async ({ page }) => {
  // The customer's Billing terms dialog has no message under its days box. A stale page that sent 31 anyway is told what is wrong, in a toast.
  const h = await asAdmin(page)
  const stamp = Date.now()
  const name = `Cap Words ${stamp}`
  const cust = (await (await page.request.post('/api/v1/customers', { ...h, data: { name, phone: `9${String(stamp).slice(-9)}` } })).json()).data as { id: string }
  try {
    await page.goto('/billing?tab=customers')
    await page.getByPlaceholder('Search name, phone, GSTIN…').fill(name)
    const loaded = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === `/api/v1/billing/customers/${cust.id}/profile`)
    await page.getByRole('row', { name: new RegExp(name) }).getByRole('button', { name: 'Terms' }).click()
    await loaded
    const dlg = page.getByRole('dialog', { name: `Billing terms · ${name}` })
    await dlg.getByLabel('Credit days').fill('20')
    // The screen cannot send 31, so the request is changed on its way out, as an old page would have sent it.
    await page.route(`**/api/v1/billing/customers/${cust.id}/profile`, async (route) => {
      if (route.request().method() !== 'PUT') return route.continue()
      await route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), creditDays: 31 }) })
    })
    await dlg.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Credit days can be 30 at most.').first()).toBeVisible()
    await expect(page.getByText('Please check the highlighted fields')).toHaveCount(0)
    await expect(dlg).toBeVisible()
    await page.unroute(`**/api/v1/billing/customers/${cust.id}/profile`)
    expect((await (await page.request.get(`/api/v1/billing/customers/${cust.id}/profile`, h)).json()).data.creditDays, 'nothing was saved').not.toBe(31)
  } finally {
    await page.request.delete(`/api/v1/customers/${cust.id}`, h)
  }
})

test('Partners: a partner’s “Our credit terms” says it is reminded, and the days stop at 30', async ({ page, problems }) => {
  await signIn(page, 'admin@demo.local')
  await page.goto('/partners?view=network')
  await page.getByRole('radio', { name: 'Distributors' }).click()
  // The list keeps the old rows until the new ones come: wait until every row is a distributor.
  await expect(page.locator('tbody tr', { hasNotText: 'Distributor · ' })).toHaveCount(0)
  await page.locator('tbody tr').first().click()
  await page.getByRole('button', { name: /Our credit terms/ }).click()
  const dlg = page.getByRole('dialog', { name: /^Billing terms · / })
  await expect(dlg.getByText(REMINDED_PARTNER)).toBeVisible()
  await stopsAtThirty(dlg.getByLabel('Credit days'), dlg)
  expect(problems).toEqual([])
})

test('Credit history: a change no person made says "Changed automatically", a change by hand still says so', async ({ page }) => {
  // The start-up limit of 30 days leaves an entry with no person behind it; the server marks it `auto`. The entries here are made up on the way in.
  const row = (id: string, extra: Record<string, unknown>) => ({
    id, kind: 'vendor', at: new Date().toISOString(), from: { limit: 0, days: 45 }, to: { limit: 0, days: 30 }, why: 'edit', requestNumber: '', note: '', byName: '',
    providerName: 'Some Vendor', partyName: 'Demo company', ...extra,
  })
  const items = [
    row('a'.repeat(24), { note: 'Credit days are limited to 30 days', auto: true }),
    row('b'.repeat(24), { note: 'Season', byName: 'Priya Raman', auto: false, from: { limit: 0, days: 10 }, to: { limit: 0, days: 20 } }),
  ]
  await page.route('**/api/v1/finance/credit-history**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { items, total: items.length } }) }))
  await signIn(page, 'admin@demo.local')
  await page.goto('/finance?tab=history')
  const auto = page.locator('li', { hasText: 'Credit days are limited to 30 days' })
  await expect(auto).toContainText('Changed automatically')
  await expect(auto).not.toContainText('Changed by hand')
  const hand = page.locator('li', { hasText: 'Season' })
  await expect(hand).toContainText('Changed by hand')
  await expect(hand).toContainText('Priya Raman')
})
