import type { Page } from '@playwright/test'
import { test, expect, signIn, PASSWORD } from './fixtures'

/**
 * Billing Desk lists (invoices, quotations, purchases): status tabs with live counts, search,
 * period, the filter panel with chips, sorting, row actions and the footer totals. Reads the demo
 * data; nothing is created, paid or sent here.
 */

type Meta = { total: number; page: number; pages: number; tabs: Record<string, number>; sums: Record<string, number> }
const inr = (paise: number) => `₹${Math.round(paise / 100).toLocaleString('en-IN')}`
const rupees = (s: string | null) => Number((s || '').replace(/[^\d.]/g, ''))

/** The next list response (with its tab counts and totals) whose address matches. */
function nextList(page: Page, path: string, match: (url: URL) => boolean = () => true) {
  return page
    .waitForResponse((r) => {
      const u = new URL(r.url())
      return u.pathname === `/api/v1${path}` && u.searchParams.get('summary') === 'true' && r.ok() && match(u)
    })
    .then(async (r) => ({ url: new URL(r.url()), meta: (await r.json()).meta as Meta }))
}

const rows = (page: Page) => page.locator('tbody tr')
const amountOf = async (page: Page, i: number) => rupees(await rows(page).nth(i).locator('td').first().locator('b').textContent())
const pills = (page: Page) => page.locator('[aria-label="Totals of the list"]')

test.describe('Billing Desk lists', () => {
  test('invoice tabs count over the same filters and the footer totals what is in view', async ({ page }) => {
    await signIn(page, 'admin@demo.local')
    const first = nextList(page, '/billing/docs', (u) => u.searchParams.get('type') === 'invoice')
    await page.goto('/billing?tab=invoice')
    const { url, meta } = await first
    // This year by default.
    const year = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 4)
    expect(url.searchParams.get('from')).toBe(`${year}-01-01`)
    await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('year')

    const tabs = page.getByRole('tablist', { name: 'Invoices by status' })
    for (const [key, label] of [['all', 'All'], ['unpaid', 'Unpaid'], ['partial', 'Partial'], ['paid', 'Paid'], ['overdue', 'Overdue'], ['cancelled', 'Cancelled'], ['drafts', 'Drafts']]) {
      await expect(tabs.getByRole('tab', { name: new RegExp(`^${label}\\s*${meta.tabs[key]}$`) })).toBeVisible()
    }
    await expect(pills(page)).toContainText(`Total${inr(meta.sums.total)}`)
    await expect(pills(page)).toContainText(`Received${inr(meta.sums.received)}`)
    await expect(pills(page)).toContainText(`Due${inr(meta.sums.due)}`)
    await expect(page.getByRole('navigation', { name: 'Pages' })).toContainText(`${meta.page} / ${Math.max(1, meta.pages)}`)
    await expect(rows(page)).toHaveCount(Math.min(25, meta.total))
    // Each row: who made it, the customer's phone, the weekday under the date.
    await expect(rows(page).first().locator('td').nth(2)).toContainText(/by \S+/)
    await expect(rows(page).first().locator('td').nth(4)).toContainText(/(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/)

    // The Overdue tab: only invoices past their due date, and the totals follow.
    const overdue = nextList(page, '/billing/docs', (u) => u.searchParams.get('tab') === 'overdue')
    await tabs.getByRole('tab', { name: /^Overdue/ }).click()
    const od = await overdue
    await expect(page).toHaveURL(/show=overdue/)
    await expect(tabs.getByRole('tab', { name: /^Overdue/ })).toHaveAttribute('aria-selected', 'true')
    expect(od.meta.tabs).toEqual(meta.tabs) // the counts do not depend on the tab itself
    if (od.meta.total) {
      await expect(rows(page)).toHaveCount(Math.min(25, od.meta.total))
      for (let i = 0; i < Math.min(5, od.meta.total); i++) await expect(rows(page).nth(i).locator('td').nth(1)).toContainText(/overdue/i)
    } else {
      await expect(page.getByText('No invoices here.')).toBeVisible()
    }
    await expect(pills(page)).toContainText(`Due${inr(od.meta.sums.due)}`)

    // Search narrows the counts too.
    await tabs.getByRole('tab', { name: /^All/ }).click()
    await expect(page).not.toHaveURL(/show=/)
    const searched = nextList(page, '/billing/docs', (u) => u.searchParams.get('q') === 'Bharat')
    await page.getByRole('searchbox', { name: /Search number, customer or phone/ }).fill('Bharat')
    const s = await searched
    expect(s.meta.tabs.all).toBeLessThan(meta.tabs.all)
    await expect(tabs.getByRole('tab', { name: new RegExp(`^All\\s*${s.meta.tabs.all}$`) })).toBeVisible()
    for (let i = 0; i < Math.min(3, s.meta.total); i++) await expect(rows(page).nth(i).locator('td').nth(3)).toContainText(/Bharat/i)
  })

  test('the filter panel narrows by amount, shows chips, and the columns sort', async ({ page }) => {
    await signIn(page, 'admin@demo.local')
    const all = nextList(page, '/billing/docs', (u) => u.searchParams.get('type') === 'invoice' && !u.searchParams.has('from'))
    await page.goto('/billing?tab=invoice&period=all')
    const before = await all
    await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('all')

    await page.getByRole('button', { name: /^Filter/ }).click()
    const panel = page.getByRole('dialog', { name: 'Filter the list' })
    await expect(panel.getByLabel('Delivery')).toBeVisible() // invoices and challans only
    await panel.getByLabel('Amount from (₹)').fill('20000')
    const filtered = nextList(page, '/billing/docs', (u) => u.searchParams.get('amountMin') === '20000')
    await panel.getByRole('button', { name: 'Apply filter' }).click()
    const f = await filtered
    await expect(panel).toBeHidden()
    await expect(page).toHaveURL(/amountMin=20000/)
    await expect(page.getByRole('button', { name: 'Remove filter From ₹20,000' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Filter, 1 on' })).toBeVisible()
    expect(f.meta.tabs.all).toBeLessThan(before.meta.tabs.all)
    await expect(rows(page)).toHaveCount(Math.min(25, f.meta.total))
    for (let i = 0; i < Math.min(8, f.meta.total); i++) expect(await amountOf(page, i)).toBeGreaterThanOrEqual(20000)

    // Highest amount first, then lowest first.
    const desc = nextList(page, '/billing/docs', (u) => u.searchParams.get('sort') === '-amount')
    await page.locator('thead').getByRole('button', { name: 'Amount' }).click()
    await desc
    await expect(page).toHaveURL(/sort=-amount/)
    await expect.poll(async () => (await amountOf(page, 0)) >= (await amountOf(page, 1))).toBe(true)
    const asc = nextList(page, '/billing/docs', (u) => u.searchParams.get('sort') === 'amount')
    await page.locator('thead').getByRole('button', { name: 'Amount' }).click()
    await asc
    await expect.poll(async () => (await amountOf(page, 0)) <= (await amountOf(page, 1))).toBe(true)

    // The chip takes the filter off; the panel's dates switch the period to custom dates.
    await page.getByRole('button', { name: 'Remove filter From ₹20,000' }).click()
    await expect(page).not.toHaveURL(/amountMin/)
    await page.getByRole('button', { name: /^Filter/ }).click()
    await panel.getByLabel('Date from').fill('2026-11-01')
    await panel.getByLabel('Date to').fill('2026-11-30')
    const dated = nextList(page, '/billing/docs', (u) => u.searchParams.get('from') === '2026-11-01' && u.searchParams.get('to') === '2026-11-30')
    await panel.getByRole('button', { name: 'Apply filter' }).click()
    await dated
    await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('custom')
    // Picking a period again drops the dates.
    const month = nextList(page, '/billing/docs', (u) => (u.searchParams.get('from') || '').endsWith('-01') && u.searchParams.get('from') !== '2026-11-01')
    await page.getByRole('combobox', { name: 'Period' }).selectOption('month')
    await month
    await expect(page).not.toHaveURL(/from=/)
  })

  test('the filter panel stays on a short window and scrolls inside, so "Apply filter" can always be reached', async ({ page }) => {
    await signIn(page, 'admin@demo.local')
    await page.setViewportSize({ width: 1440, height: 420 })
    await page.goto('/billing?tab=invoice&period=all')
    await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('all')
    await page.getByRole('button', { name: /^Filter/ }).click()
    const panel = page.getByRole('dialog', { name: 'Filter the list' })
    await expect(panel.getByLabel('Delivery')).toBeVisible()
    // Neither above nor below the button is room for the whole panel: it takes the room there is and scrolls inside.
    await expect(async () => {
      const box = (await panel.boundingBox())!
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height).toBeLessThanOrEqual(420)
    }).toPass({ timeout: 10_000 })
    expect(await panel.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await panel.getByLabel('Amount from (₹)').fill('20000')
    const filtered = nextList(page, '/billing/docs', (u) => u.searchParams.get('amountMin') === '20000')
    await panel.getByRole('button', { name: 'Apply filter' }).click()
    await filtered
    await expect(page).toHaveURL(/amountMin=20000/)
  })

  test('row actions: payment, quick view, send and the menu follow the document', async ({ page }) => {
    await signIn(page, 'admin@demo.local')
    const unpaid = nextList(page, '/billing/docs', (u) => u.searchParams.get('tab') === 'unpaid')
    await page.goto('/billing?tab=invoice&period=all&show=unpaid')
    const u = await unpaid
    test.skip(!u.meta.total, 'No unpaid invoices in the demo data')
    const row = rows(page).first()
    const number = (await row.locator('td').nth(2).locator('b').textContent())!.trim()
    const due = rupees(await row.locator('td').first().locator('span').textContent())

    // ₹ opens the payment dialog for this invoice's balance (cancelled here: nothing is recorded).
    await row.getByRole('button', { name: `Record payment for ${number}` }).click()
    const pay = page.getByRole('dialog', { name: 'Record payment' })
    await expect(pay).toContainText(`Balance due: ₹${due.toLocaleString('en-IN')}`)
    await pay.getByRole('button', { name: 'Cancel' }).click()
    await expect(pay).toBeHidden()

    // The eye opens the quick view; the list stays where it was.
    await row.getByRole('button', { name: `View ${number}` }).click()
    const sheet = page.getByRole('dialog', { name: number })
    await expect(sheet).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(page).toHaveURL(/tab=invoice/)

    // Send opens the same compose window as the document (or says mail is not set up); it is closed unsent.
    const send = row.getByRole('button', { name: `Send ${number} by email` })
    if (await send.count()) {
      await send.click()
      const compose = page.getByRole('dialog', { name: 'New email' })
      await expect(compose).toBeVisible()
      await expect(compose.getByText(/Email is not set up|Subject/).first()).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(compose).toBeHidden()
    }

    // An unpaid invoice can be edited, duplicated, credited and cancelled.
    await row.getByRole('button', { name: `More actions for ${number}` }).click()
    const menu = page.getByRole('menu')
    for (const item of ['Edit', 'Duplicate', 'Download PDF', 'Print', 'Credit note', 'Cancel invoice']) await expect(menu.getByRole('menuitem', { name: item, exact: true })).toBeVisible()
    await menu.getByRole('menuitem', { name: 'Duplicate' }).click()
    await expect(page).toHaveURL(/\/billing\/new\?type=invoice&copy=[a-f0-9]{24}/)

    // A paid invoice: no payment button, and no edit or cancel.
    const paid = nextList(page, '/billing/docs', (x) => x.searchParams.get('tab') === 'paid')
    await page.goto('/billing?tab=invoice&period=all&show=paid')
    await paid
    const p = rows(page).first()
    const pn = (await p.locator('td').nth(2).locator('b').textContent())!.trim()
    await expect(p.getByRole('button', { name: `Record payment for ${pn}` })).toHaveCount(0)
    await p.getByRole('button', { name: `More actions for ${pn}` }).click()
    await expect(page.getByRole('menuitem', { name: 'Download PDF' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Edit', exact: true })).toHaveCount(0)
    await expect(page.getByRole('menuitem', { name: /^Cancel/ })).toHaveCount(0)
    await page.keyboard.press('Escape')

    // Clicking the row itself still opens the document page.
    await p.locator('td').nth(3).click()
    await expect(page).toHaveURL(/\/billing\/[a-f0-9]{24}$/)
  })

  test('quotations: Open, Closed and Lost tabs, the Closed total, and convert only where allowed', async ({ page }) => {
    await signIn(page, 'admin@demo.local')
    const first = nextList(page, '/billing/docs', (u) => u.searchParams.get('type') === 'quotation')
    await page.goto('/billing?tab=quotation&period=all')
    const { meta } = await first
    const tabs = page.getByRole('tablist', { name: 'Quotations by status' })
    for (const [key, label] of [['open', 'Open'], ['closed', 'Closed'], ['lost', 'Lost'], ['cancelled', 'Cancelled'], ['drafts', 'Drafts']]) {
      await expect(tabs.getByRole('tab', { name: new RegExp(`^${label}\\s*${meta.tabs[key]}$`) })).toBeVisible()
    }
    await expect(pills(page)).toContainText(`Closed${inr(meta.sums.closed)}`)
    await expect(page.getByRole('button', { name: 'Create quotation' })).toBeVisible()

    const lost = nextList(page, '/billing/docs', (u) => u.searchParams.get('tab') === 'lost')
    await tabs.getByRole('tab', { name: /^Lost/ }).click()
    const l = await lost
    for (let i = 0; i < Math.min(5, l.meta.total); i++) await expect(rows(page).nth(i).locator('td').nth(1)).toContainText('Rejected')

    // A sent quotation converts to proforma or challan; to an invoice only once approved.
    const open = nextList(page, '/billing/docs', (u) => u.searchParams.get('tab') === 'open')
    await tabs.getByRole('tab', { name: /^Open/ }).click()
    const o = await open
    test.skip(!o.meta.total, 'No open quotations in the demo data')
    const row = rows(page).first()
    await expect(row.locator('td').nth(1)).toContainText('Sent')
    const number = (await row.locator('td').nth(2).locator('b').textContent())!.trim()
    await row.getByRole('button', { name: `More actions for ${number}` }).click()
    await expect(page.getByRole('menuitem', { name: 'To proforma' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'To delivery challan' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'To invoice' })).toHaveCount(0)
    await page.keyboard.press('Escape')
  })

  test('purchases: tabs, filter by vendor, totals and paying a bill from its row', async ({ page }) => {
    await signIn(page, 'admin@demo.local')
    const first = nextList(page, '/billing/purchases')
    await page.goto('/billing?tab=purchases&period=all')
    const { meta } = await first
    const tabs = page.getByRole('tablist', { name: 'Purchases by status' })
    for (const [key, label] of [['all', 'All'], ['unpaid', 'Unpaid'], ['partial', 'Partial'], ['paid', 'Paid'], ['overdue', 'Overdue'], ['cancelled', 'Cancelled']]) {
      await expect(tabs.getByRole('tab', { name: new RegExp(`^${label}\\s*${meta.tabs[key]}$`) })).toBeVisible()
    }
    await expect(tabs.getByRole('tab', { name: /^Drafts/ })).toHaveCount(0) // purchases are never drafts
    await expect(pills(page)).toContainText(`Total${inr(meta.sums.total)}`)
    await expect(pills(page)).toContainText(`Paid${inr(meta.sums.paid)}`)
    await expect(pills(page)).toContainText(`Due${inr(meta.sums.due)}`)

    // Filter by vendor: every row is that vendor's, and the chip says so.
    const vendor = (await rows(page).first().locator('td').nth(3).locator('b').textContent())!.trim()
    await page.getByRole('button', { name: /^Filter/ }).click()
    const panel = page.getByRole('dialog', { name: 'Filter the list' })
    await expect(panel.getByLabel('Delivery')).toHaveCount(0)
    await panel.getByLabel('Vendor').fill(vendor)
    const byVendor = nextList(page, '/billing/purchases', (u) => u.searchParams.get('vendor') === vendor)
    await panel.getByRole('button', { name: 'Apply filter' }).click()
    const v = await byVendor
    await expect(page.getByRole('button', { name: `Remove filter Vendor: ${vendor}` })).toBeVisible()
    await expect(rows(page)).toHaveCount(Math.min(25, v.meta.total))
    for (let i = 0; i < Math.min(5, v.meta.total); i++) await expect(rows(page).nth(i).locator('td').nth(3)).toContainText(vendor)
    await page.getByRole('button', { name: `Remove filter Vendor: ${vendor}` }).click()

    // ₹ on a bill with a balance opens "Pay this bill" for that balance (closed without paying).
    const unpaid = nextList(page, '/billing/purchases', (u) => u.searchParams.get('tab') === 'unpaid')
    await tabs.getByRole('tab', { name: /^Unpaid/ }).click()
    const un = await unpaid
    test.skip(!un.meta.total, 'No unpaid purchases in the demo data')
    const row = rows(page).first()
    const number = (await row.locator('td').nth(2).locator('b').textContent())!.trim()
    const due = rupees(await row.locator('td').first().locator('span').textContent())
    await row.getByRole('button', { name: new RegExp(`^Pay .+ for ${number.replace(/\//g, '\\/')}$`) }).click()
    const pay = page.getByRole('dialog', { name: 'Pay this bill' })
    await expect(pay).toContainText(`₹${due.toLocaleString('en-IN')}`)
    await pay.getByRole('button', { name: 'Cancel' }).click()
    await expect(pay).toBeHidden()
  })

  test('someone who may only view bills gets no create, export, payment or edit actions', async ({ page }) => {
    // A Sales admin (Kavya) narrowed to viewing bills for this test (Team → her features), then put back.
    const login = await page.request.post('/api/v1/auth/login', { data: { email: 'admin@demo.local', password: PASSWORD } })
    const admin = { authorization: `Bearer ${(await login.json()).data.accessToken}` }
    const people = (await (await page.request.get('/api/v1/users?q=leader%40demo.local', { headers: admin })).json()).data as { id: string; email: string }[]
    const kavya = people.find((p) => p.email === 'leader@demo.local')!.id
    const now = (await (await page.request.get(`/api/v1/users/${kavya}/features`, { headers: admin })).json()).data.effective as string[]
    const actions = ['billing.create', 'billing.edit', 'billing.delete', 'billing.export', 'billing.approve', 'payments.create', 'payments.delete']
    expect((await page.request.put(`/api/v1/users/${kavya}/features`, { headers: admin, data: { permissions: now.filter((p) => !actions.includes(p)) } })).status()).toBe(200)
    try {
      await signIn(page, 'leader@demo.local')
      const unpaid = nextList(page, '/billing/docs', (u) => u.searchParams.get('tab') === 'unpaid')
      await page.goto('/billing?tab=invoice&period=all&show=unpaid')
      const u = await unpaid
      await expect(page.getByRole('tablist', { name: 'Invoices by status' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Create invoice' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Export' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: /^Record payment for/ })).toHaveCount(0)
      test.skip(!u.meta.total, 'No unpaid invoices in the demo data')
      const number = (await rows(page).first().locator('td').nth(2).locator('b').textContent())!.trim()
      await rows(page).first().getByRole('button', { name: `More actions for ${number}` }).click()
      await expect(page.getByRole('menuitem', { name: 'Download PDF' })).toBeVisible()
      for (const item of ['Edit', 'Duplicate', 'Credit note', 'Cancel invoice']) await expect(page.getByRole('menuitem', { name: item, exact: true })).toHaveCount(0)
    } finally {
      await page.request.put(`/api/v1/users/${kavya}/features`, { headers: admin, data: { reset: true } })
    }
  })
})
