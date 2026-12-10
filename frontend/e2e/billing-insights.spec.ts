import { test, expect, signIn } from './fixtures'
import type { Page, Response } from '@playwright/test'

/**
 * Billing → Insights. Every figure checked here is read from the /billing/insights response the page
 * loaded, never hardcoded. The spec only reads: it changes the period and the views, nothing in the books.
 */

type Aging = { total: number; count: number; buckets: { key: string; amount: number }[] }
type Flow = { key: string; label: string }
type Insights = {
  from: string
  to: string
  bucket: 'day' | 'week' | 'month'
  previous: { from: string; to: string }
  overview: { series: { key: string }[]; totals: { sales: number; purchases?: number; expenses?: number; net: number | null } }
  receivables: Aging
  payables: Aging | null
  cash: { byMode: Flow[]; byAccount: Flow[] | null }
  expenses: { top: { name: string }[] } | null
  customers: { top: { id: string; name: string }[] }
  vendors: { top: { id: string; name: string }[] } | null
  products: { top: { name: string }[] }
  categories: { rows: { name: string; units: number; revenue: number }[] } | null
  inventory: { tracked: number } | null
}

const isInsights = (r: Response) => r.url().includes('/api/v1/billing/insights?') && r.request().method() === 'GET' && r.ok()
const read = async (r: Promise<Response>) => (await (await r).json()).data as Insights
const query = (r: Response) => Object.fromEntries(new URL(r.url()).searchParams)
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
/** The page's compact rupees (₹1.2L, ₹3.4K), from paise. */
const short = (paise: number) => {
  const neg = paise < 0
  const r = Math.abs(paise) / 100
  const s = r >= 1e7 ? `₹${(r / 1e7).toFixed(r >= 1e8 ? 0 : 1)}Cr` : r >= 1e5 ? `₹${(r / 1e5).toFixed(r >= 1e6 ? 0 : 1)}L` : r >= 1e3 ? `₹${(r / 1e3).toFixed(r >= 1e4 ? 0 : 1)}K` : `₹${r.toFixed(0)}`
  return neg ? `−${s}` : s
}
const inr = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
const panel = (page: Page, title: string) => page.locator('section').filter({ has: page.getByRole('heading', { name: title, exact: true }) })

test('Insights: greeting and period, business overview against the previous period, ageing, cash flow, customers, vendors, products, categories and stock', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  let d!: Insights

  await test.step('opens on the last 30 days with a greeting and the period it is compared with', async () => {
    const res = page.waitForResponse(isInsights)
    await page.goto('/billing?tab=insights')
    const r = await res
    expect(query(r)).toEqual({ from: addDays(istToday(), -29), to: istToday() })
    d = (await r.json()).data as Insights
    expect(d.bucket).toBe('day')
    await expect(page.getByRole('heading', { name: /^Good (morning|afternoon|evening)/ })).toBeVisible()
    await expect(page.getByLabel('Period', { exact: true })).toHaveValue('30d')
    await expect(page.getByText(/compared with/)).toBeVisible()
  })

  await test.step('business overview: totals, a bar per day beside the previous period, other measures and a table', async () => {
    const o = panel(page, 'Business overview')
    await expect(o.getByText(short(d.overview.totals.sales), { exact: true }).first()).toBeVisible()
    if (d.overview.totals.net !== null) await expect(o.getByText(short(d.overview.totals.net), { exact: true }).first()).toBeVisible()
    await expect(o.getByRole('img', { name: new RegExp(`^Sales per day: ${inr(d.overview.totals.sales)} in this period`) })).toBeVisible()
    await expect(o.getByRole('list', { name: 'Legend' })).toContainText('Previous period')
    if (d.overview.totals.purchases !== undefined) {
      await o.getByRole('radio', { name: 'Purchases' }).click()
      await expect(o.getByRole('img', { name: new RegExp(`^Purchases per day: ${inr(d.overview.totals.purchases)}`) })).toBeVisible()
    }
    await o.getByRole('radio', { name: 'Table' }).click()
    const table = o.getByRole('table')
    await expect(table.locator('tbody tr')).toHaveCount(d.overview.series.length)
    await expect(table.locator('tfoot')).toContainText(inr(d.overview.totals.purchases ?? d.overview.totals.sales))
    await o.getByRole('radio', { name: 'Chart' }).click()
    await o.getByRole('radio', { name: 'Sales' }).click()
  })

  await test.step('receivables and payables by age, with collections', async () => {
    const r = panel(page, 'Receivables')
    await expect(r.getByText(short(d.receivables.total), { exact: true })).toBeVisible()
    await expect(r.getByRole('img', { name: /^Receivables by age:/ })).toBeVisible()
    await expect(r.getByText('Over 20 days past due')).toBeVisible()
    await expect(r.getByText('Collection rate')).toBeVisible()
    await expect(r.getByRole('link', { name: 'Overdue invoices' })).toHaveAttribute('href', '/billing?tab=invoice&overdue=true')
    if (d.payables) await expect(panel(page, 'Payables').getByText(short(d.payables.total), { exact: true })).toBeVisible()
  })

  await test.step('cash flow by mode and by account', async () => {
    const c = panel(page, 'Cash flow')
    await expect(c.locator('tbody tr')).toHaveCount(d.cash.byMode.length)
    if (d.cash.byMode[0]) await expect(c.locator('tbody tr').first()).toContainText(d.cash.byMode[0].label)
    if (d.cash.byAccount) {
      await c.getByRole('radio', { name: 'By account' }).click()
      await expect(c.getByRole('columnheader', { name: 'Account' })).toBeVisible()
      await expect(c.locator('tbody tr')).toHaveCount(d.cash.byAccount.length)
      const first = d.cash.byAccount[0]
      if (first && first.key !== 'none') await expect(c.getByRole('link', { name: first.label })).toHaveAttribute('href', `/billing/accounts/${first.key}`)
    }
  })

  await test.step('expenses, customers, vendors, products, categories and stock', async () => {
    if (d.expenses?.top[0]) await expect(panel(page, 'Expenses').getByText(d.expenses.top[0].name, { exact: true })).toBeVisible()
    const top = d.customers.top[0]
    if (top) await expect(panel(page, 'Customers').getByRole('link', { name: top.name })).toHaveAttribute('href', `/billing/ledger/customer/${top.id}`)
    if (d.vendors?.top[0]) await expect(panel(page, 'Vendors').getByText(d.vendors.top[0].name, { exact: true })).toBeVisible()
    if (d.products.top[0]) await expect(panel(page, 'Products').getByText(d.products.top[0].name, { exact: true })).toBeVisible()
    if (d.categories?.rows.length) {
      const cats = panel(page, 'Top categories')
      await expect(cats.locator('li').first()).toContainText(d.categories.rows[0].name)
      await cats.getByRole('radio', { name: 'Units' }).click()
      const most = [...d.categories.rows].sort((a, b) => b.units - a.units)[0]
      await expect(cats.locator('li').first()).toContainText(most.name)
      await expect(cats.locator('li').first()).toContainText(`${most.units.toLocaleString('en-IN')} units`)
    }
    if (d.inventory) await expect(panel(page, 'Inventory health').getByRole('link', { name: 'See low stock' })).toHaveAttribute('href', '/billing?tab=inventory&stock=low')
  })

  await test.step('a longer period is drawn by month, and a custom range asks for exactly those days', async () => {
    let res = page.waitForResponse(isInsights)
    await page.getByLabel('Period', { exact: true }).selectOption('12m')
    const year = await read(res)
    expect(year.bucket).toBe('month')
    await expect(panel(page, 'Business overview').getByRole('img', { name: /^Sales per month:/ })).toBeVisible()

    await page.getByLabel('Period', { exact: true }).selectOption('custom')
    const from = addDays(istToday(), -59)
    const to = addDays(istToday(), -45)
    res = page.waitForResponse((r) => isInsights(r) && query(r).to === to)
    await page.getByLabel('To', { exact: true }).fill(to)
    await res
    res = page.waitForResponse((r) => isInsights(r) && query(r).from === from)
    await page.getByLabel('From', { exact: true }).fill(from)
    const custom = await read(res)
    expect(custom).toMatchObject({ from, to, bucket: 'day' })
    expect(custom.overview.series).toHaveLength(15)
    expect(custom.previous).toMatchObject({ from: addDays(from, -15), to: addDays(from, -1) })
  })
})

test('Insights: a sales executive sees sales, receivables and stock but no purchases, expenses or vendors', async ({ page, problems }) => {
  void problems
  const res = page.waitForResponse(isInsights)
  await signIn(page, 'sales@demo.local')
  await page.goto('/billing?tab=insights')
  const d = await read(res)
  expect(d.payables).toBeNull()
  expect(d.vendors).toBeNull()
  expect(d.expenses).toBeNull()
  expect(d.cash.byAccount).toBeNull()
  await expect(page.getByRole('heading', { name: 'Receivables', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible()
  for (const hidden of ['Payables', 'Expenses', 'Vendors']) await expect(page.getByRole('heading', { name: hidden, exact: true })).toHaveCount(0)
  const o = panel(page, 'Business overview')
  await expect(o.getByRole('radio', { name: 'Purchases' })).toHaveCount(0)
  await expect(page.getByText('Out: none you can see.')).toBeVisible()
})
