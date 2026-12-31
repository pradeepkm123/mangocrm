import { test, expect, signIn } from './fixtures'
import type { Page, Response } from '@playwright/test'

/**
 * Billing → Products, the product window and Inventory (stock tiles, stock in / out, timeline).
 * Counts and amounts are read from the API responses the page loaded, never hardcoded. The only
 * changes it makes are to one product it creates itself (two stock adjustments), archived at the end.
 */

type Facets = { total: number; low: number; out: number; categories: { name: string; count: number }[] }
type Detail = {
  product: { id: string; name: string; category?: string; unit?: string; stock: number }
  selling: { without: number; withGst: number; gst: number; savedWithGst: boolean }
  service: { totals: { given: number; used: number; returned: number; withEngineers: number }; tickets: { id: string; ticketNo: number }[] } | null
  movesTotal: number
}
type Inv = { data: { id: string; name: string }[]; summary: { low: number; positive: number; products: number }; meta: { total: number } }
type Timeline = { data: { kind: string; product?: { name: string } }[]; meta: { total: number } }

const api = (path: string) => (r: Response) => new URL(r.url()).pathname === `/api/v1${path}` && r.request().method() === 'GET' && r.ok()
/** A GET to the path whose query has the given (decoded) values. */
const withQuery = (path: string, want: Record<string, string>) => (r: Response) => {
  const u = new URL(r.url())
  return u.pathname === `/api/v1${path}` && r.request().method() === 'GET' && r.ok() && Object.entries(want).every(([k, v]) => u.searchParams.get(k) === v)
}
const json = async <T,>(r: Promise<Response>) => ((await (await r).json()).data as T)
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

async function openProducts(page: Page, query = '') {
  const facets = page.waitForResponse(api('/billing/products/facets'))
  await page.goto(`/billing?tab=products${query}`)
  return json<Facets>(facets)
}

test('Products: chips, product window with service tickets and stock history, new product with GST; Inventory: tiles, stock in / out, timeline', async ({ page, problems }) => {
  void problems
  test.setTimeout(120_000)
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const authorization = (await authed).headers().authorization
  const stamp = Date.now()
  const name = `E2E Patch Cord ${stamp}`
  const category = `E2E Cords ${stamp}`
  let created: string | null = null

  try {
    await test.step('category chips carry the counts the API gave, and filter the list', async () => {
      const f = await openProducts(page)
      const chips = page.getByRole('group', { name: 'Filter by category or stock' })
      await expect(chips.getByRole('button', { name: `All · ${f.total}` })).toHaveAttribute('aria-pressed', 'true')
      await expect(chips.getByRole('button', { name: `Low stock · ${f.low}` })).toBeVisible()
      const cat = f.categories.find((c) => c.name === 'Cameras') || f.categories.find((c) => c.name)!
      const list = page.waitForResponse(withQuery('/products', { category: cat.name }))
      await chips.getByRole('button', { name: `${cat.name} · ${cat.count}` }).click()
      const rows = (await (await list).json()).data as unknown[]
      expect(rows).toHaveLength(cat.count)
      await expect(chips.getByRole('button', { name: `${cat.name} · ${cat.count}` })).toHaveAttribute('aria-pressed', 'true')
    })

    await test.step('a product with materials on tickets: tiles, service ticket totals, stock history, and a ticket opens', async () => {
      await openProducts(page)
      const search = page.waitForResponse(withQuery('/products', { q: 'CAT6' }))
      await page.getByLabel('Search or scan: name, SKU, brand, HSN, barcode…').fill('CAT6')
      await search
      const detail = page.waitForResponse((r) => /\/api\/v1\/billing\/products\/[0-9a-f]{24}\/detail/.test(r.url()) && r.ok())
      await page.getByRole('row', { name: /CAT6 Cable/ }).first().click()
      const d = await json<Detail>(detail)
      const dialog = page.getByRole('dialog', { name: /CAT6 Cable/ })
      await expect(dialog).toContainText(`Product · ${d.product.category}`)
      await expect(dialog).toContainText(`${rupees(d.selling.without)} without GST + GST ${rupees(d.selling.gst)}`)
      await expect(dialog).toContainText('Saved as without GST')
      expect(d.service && d.service.tickets.length).toBeTruthy()
      const t = d.service!.totals
      const totals = dialog.getByRole('region', { name: 'Used in service tickets' })
      await expect(totals).toContainText(`Given to engineers${t.given}`)
      await expect(totals).toContainText(`With engineers now${t.withEngineers}`)
      await expect(dialog.getByRole('region', { name: /Stock history/ })).toContainText(`Stock history · ${d.movesTotal}`)
      const first = d.service!.tickets[0]
      await dialog.getByRole('button', { name: `Open ticket #${first.ticketNo}` }).click()
      await expect(dialog).toBeHidden()
      const sheet = page.getByRole('dialog', { name: `Ticket #${first.ticketNo}` })
      await expect(sheet).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
    })

    await test.step('?add=1 opens the new-product form; a new category and a price with GST are saved as without GST', async () => {
      await openProducts(page, '&add=1')
      const form = page.getByRole('dialog', { name: 'New product' })
      await expect(form).toBeVisible()
      await expect(page).not.toHaveURL(/add=1/)
      await form.getByLabel('Name').fill(name)
      await form.getByRole('button', { name: 'New category' }).click()
      await form.getByLabel('New category name').fill(category)
      await form.getByRole('button', { name: 'Add', exact: true }).click()
      await expect(form.getByLabel('Category')).toHaveValue(category)
      await form.getByLabel('Selling price (₹)').fill('1180')
      await form.getByRole('switch', { name: 'Selling price includes GST' }).click()
      await expect(form).toContainText('₹1,000.00 without GST + GST ₹180.00 = ₹1,180.00')
      await form.getByLabel('Purchase price (₹)').fill('400')
      await form.getByText('Track stock for this product').click()
      await form.getByLabel('Opening stock').fill('3')
      await form.getByLabel('Low-stock alert at').fill('5')
      // A specification row with a value and no name marks only itself; the "n of 30" counter stays and the message is under the list.
      await form.getByRole('button', { name: 'Add a specification' }).click()
      await form.getByLabel('Specification 1 name').fill('Night vision')
      await form.getByRole('button', { name: 'Add a specification' }).click()
      await form.getByLabel('Specification 2 value').fill('4 MP')
      await expect(form.getByText('Give each specification a name')).toBeVisible()
      await expect(form.getByText('2 of 30')).toBeVisible()
      await expect(form.getByLabel('Specification 2 name')).toHaveAttribute('aria-invalid', 'true')
      for (const other of ['Specification 1 name', 'Specification 1 value', 'Specification 2 value']) await expect(form.getByLabel(other)).not.toHaveAttribute('aria-invalid', 'true')
      await expect(form.getByRole('button', { name: 'Save' })).toBeDisabled()
      await form.getByLabel('Specification 2 name').fill('Resolution')
      await expect(form.getByText('Give each specification a name')).toBeHidden()
      const saved = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/products' && r.request().method() === 'POST')
      await form.getByRole('button', { name: 'Save' }).click()
      const p = (await (await saved).json()).data as { id: string; price: number; priceGross: number; priceInclGst: boolean }
      created = p.id
      expect(p).toMatchObject({ price: 100000, priceGross: 118000, priceInclGst: true })
      await expect(form).toBeHidden()
      await expect(page.getByRole('group', { name: 'Filter by category or stock' }).getByRole('button', { name: `${category} · 1` })).toBeVisible()
    })

    await test.step('Inventory opens on ?stock=low with the Low stock tile pressed and the count from the API', async () => {
      const inv = page.waitForResponse(withQuery('/billing/inventory', { stock: 'low' }))
      await page.goto('/billing?tab=inventory&stock=low')
      const data = await json<Inv>(inv)
      await expect(page.getByRole('button', { name: /^Low stock/ })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByLabel('Stock', { exact: true })).toHaveValue('low')
      await expect(page.getByText(`${data.meta.total} record`)).toBeVisible()
      const positive = page.waitForResponse(withQuery('/billing/inventory', { stock: 'positive' }))
      await page.getByRole('button', { name: /^Positive stock/ }).click()
      const pos = await json<Inv>(positive)
      expect(pos.meta.total).toBe(pos.summary.positive)
      await expect(page.getByRole('button', { name: /^Positive stock/ })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('button', { name: /^Low stock/ })).toHaveAttribute('aria-pressed', 'false')
    })

    await test.step('Stock in and Stock out on the new product, with notes', async () => {
      const search = page.waitForResponse(withQuery('/billing/inventory', { q: name }))
      await page.getByLabel('Search or scan: item, SKU, brand, barcode…').fill(name)
      await search
      const row = page.getByRole('row', { name: new RegExp(name) })
      await row.getByRole('button', { name: `Stock in ${name}` }).click()
      let dialog = page.getByRole('dialog', { name: 'Stock in' })
      await expect(dialog).toContainText(`${name} · now 3 Nos`)
      await dialog.getByLabel('Quantity').fill('2')
      await dialog.getByLabel('Note').fill('Received from supplier')
      await dialog.getByRole('button', { name: /^Save/ }).click()
      await expect(dialog).toBeHidden()
      await expect(row).toContainText('5 Nos')
      await row.getByRole('button', { name: `Stock out ${name}` }).click()
      dialog = page.getByRole('dialog', { name: 'Stock out' })
      await dialog.getByLabel('Quantity').fill('9')
      await expect(dialog).toContainText('Only 5 Nos in stock')
      await expect(dialog.getByRole('button', { name: /^Save/ })).toBeDisabled()
      await dialog.getByLabel('Quantity').fill('1')
      await dialog.getByLabel('Note').fill('Used for demo')
      await dialog.getByRole('button', { name: /^Save/ }).click()
      await expect(dialog).toBeHidden()
      await expect(row).toContainText('4 Nos')
      // The product window shows the price as typed and the two adjustments.
      const detail = page.waitForResponse((r) => r.url().includes(`/api/v1/billing/products/${created}/detail`) && r.ok())
      await row.getByRole('button', { name: `Open ${name}` }).click()
      const d = await json<Detail>(detail)
      expect(d.movesTotal).toBe(3)
      const win = page.getByRole('dialog', { name: new RegExp(name) })
      await expect(win).toContainText('Saved as with GST')
      await expect(win).toContainText(`Product · ${category}`)
      await expect(win.getByRole('region', { name: /Stock history/ })).toContainText('Used for demo')
      await win.getByRole('button', { name: 'Close' }).first().click()
      await expect(win).toBeHidden()
    })

    await test.step('Timeline: every movement, filtered by type and by product', async () => {
      const tl = page.waitForResponse(api('/billing/inventory/timeline'))
      await page.getByRole('radio', { name: 'Timeline' }).click()
      const all = await json<Timeline>(tl)
      await expect(page.getByText(`${all.meta.total} record`)).toBeVisible()
      const issues = page.waitForResponse(withQuery('/billing/inventory/timeline', { kind: 'job_issue' }))
      await page.getByLabel('Movement type').selectOption('job_issue')
      const iss = await json<Timeline>(issues)
      expect(iss.data.length).toBeGreaterThan(0)
      expect(iss.data.every((m) => m.kind === 'job_issue')).toBe(true)
      await expect(page.getByRole('list', { name: 'Stock timeline' }).getByText('To engineer', { exact: true })).toHaveCount(iss.data.length)
      await page.getByLabel('Movement type').selectOption('')
      const mine = page.waitForResponse(withQuery('/billing/inventory/timeline', { q: name }))
      await page.getByLabel('Search product, bill, ticket or note…').fill(name)
      const m = await json<Timeline>(mine)
      expect(m.data.map((x) => x.kind)).toEqual(['adjustment', 'adjustment', 'opening'])
      await expect(page.getByRole('list', { name: 'Stock timeline' }).getByRole('listitem')).toHaveCount(3)
    })
  } finally {
    if (created) {
      const r = await page.request.delete(`/api/v1/products/${created}`, { headers: { authorization } })
      expect(r.ok()).toBe(true)
    }
  }
})
