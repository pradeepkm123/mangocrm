import { test, expect, signIn } from './fixtures'
import type { Page } from '@playwright/test'

/**
 * Business overview graphs and the owner's own to-do cards on the dashboard.
 * Numbers are read from the API responses the pages loaded, never hardcoded. The only change it
 * makes is to a to-do it creates for itself, which it deletes again at the end.
 */

type Trend = { month: string; total: number; n: number }
type Dash = { range: { from: string; to: string }; revenue: { trend: Trend[] }; leads: { bySource: { source: string; n: number }[] } }

const isDash = (url: string) => /\/api\/v1\/dashboard(\?|$)/.test(url)
const monthName = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const monthEnd = (m: string) => {
  const [y, mo] = m.split('-').map(Number)
  return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`
}
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const plusDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`)
  x.setUTCDate(x.getUTCDate() + n)
  return x.toISOString().slice(0, 10)
}

async function openDashboard(page: Page) {
  const res = page.waitForResponse((r) => isDash(r.url()) && r.ok())
  await page.goto('/dashboard')
  return (await (await res).json()).data as Dash
}

test('graphs open the matching lists, and a to-do is rescheduled from the dashboard', async ({ page, problems }) => {
  void problems
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const authorization = (await authed).headers().authorization

  await test.step('a Collections bar opens that month on the Payments page, with the same count and total', async () => {
    const dash = await openDashboard(page)
    const months = dash.revenue.trend.filter((t) => t.total > 0)
    expect(months.length, 'the demo has payments').toBeGreaterThan(0)
    // A keyboard link under the chart for every month with payments.
    for (const t of months) {
      await expect(page.getByRole('link', { name: new RegExp(`^${monthName(t.month)}: ₹`) })).toHaveAttribute('href', `/payments?from=${t.month}-01&to=${monthEnd(t.month)}`)
    }
    // Only non-zero bars are drawn, so bar i is months[i]; check the first and the last.
    const bars = page.getByRole('img', { name: 'Payments collected per month' }).locator('path.recharts-rectangle')
    await expect(bars).toHaveCount(months.length)
    for (const i of [...new Set([0, months.length - 1])]) {
      const t = months[i]
      if (i > 0) await openDashboard(page)
      // Payments opens on Accounts & timeline; its customer-payment totals for the month match the bar.
      const list = page.waitForResponse((r) => r.url().includes('/api/v1/billing/timeline?') && r.url().includes(`from=${t.month}-01`) && r.ok())
      await bars.nth(i).click({ force: true })
      await expect(page).toHaveURL(`/payments?from=${t.month}-01&to=${monthEnd(t.month)}`)
      const meta = (await (await list).json()).meta as { totals: { customerPayments: { n: number; amount: number } } }
      expect(meta.totals.customerPayments.n, `${t.month}: payments listed`).toBe(t.n)
      expect(meta.totals.customerPayments.amount, `${t.month}: amount listed`).toBe(t.total)
      await expect(page.getByLabel('From', { exact: true })).toHaveValue(`${t.month}-01`)
      await expect(page.getByLabel('To', { exact: true })).toHaveValue(monthEnd(t.month))
    }
  })

  await test.step("a Lead sources bar opens that source's leads created in the dashboard's range", async () => {
    const dash = await openDashboard(page)
    const drawn = dash.leads.bySource.filter((s) => s.n > 0)
    const i = drawn.findIndex((s) => s.source !== 'Unknown')
    expect(i, 'the demo has leads with a source this month').toBeGreaterThanOrEqual(0)
    const s = drawn[i]
    const list = page.waitForResponse((r) => r.url().includes('/api/v1/leads?') && r.url().includes('source=') && r.ok())
    await page.getByRole('img', { name: 'New leads by source' }).locator('path.recharts-rectangle').nth(i).click({ force: true })
    await page.waitForURL((u) => u.pathname === '/leads')
    const u = new URL(page.url())
    expect([u.searchParams.get('source'), u.searchParams.get('from'), u.searchParams.get('to')]).toEqual([s.source, dash.range.from, dash.range.to])
    expect(((await (await list).json()).meta as { total: number }).total, `${s.source}: leads listed`).toBe(s.n)
    await expect(page.getByRole('button', { name: `Remove filter: source ${s.source}` })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Remove filter: created dates' })).toBeVisible()
  })

  await test.step('a to-do of today is rescheduled to next week from its menu', async () => {
    const today = istToday()
    const title = `E2E reschedule ${Date.now()}`
    const created = await page.request.post('/api/v1/tasks', { headers: { authorization }, data: { title, date: today, time: '00:00', type: 'Task' } })
    expect(created.ok(), await created.text()).toBeTruthy()
    const id = (await created.json()).data.id as string
    try {
      await openDashboard(page)
      // On today's list (Today tasks) and first in the calendar's day, with a menu.
      await expect(page.getByRole('checkbox', { name: `Done: ${title}` })).toBeVisible()
      await page.getByRole('button', { name: `More for “${title}”` }).first().click()
      await page.getByRole('menuitem', { name: 'Reschedule…' }).click()
      const dialog = page.getByRole('dialog', { name: 'Reschedule' })
      await expect(dialog.getByText(title)).toBeVisible()
      await dialog.getByRole('button', { name: 'Next week' }).click()
      await expect(dialog.getByRole('button', { name: 'Next week' })).toHaveAttribute('aria-pressed', 'true')
      const saved = page.waitForResponse((r) => r.url().endsWith(`/api/v1/tasks/${id}`) && r.request().method() === 'PATCH')
      await dialog.getByRole('button', { name: 'Save' }).click()
      const res = await saved
      expect(res.status()).toBe(200)
      expect(JSON.parse(res.request().postData() || '{}')).toMatchObject({ date: plusDays(today, 7), time: '00:00' })
      await expect(dialog).toBeHidden()
      // It leaves today's cards.
      await expect(page.getByRole('checkbox', { name: `Done: ${title}` })).toHaveCount(0)
      await expect(page.getByRole('button', { name: `More for “${title}”` })).toHaveCount(0)
    } finally {
      await page.request.delete(`/api/v1/tasks/${id}`, { headers: { authorization } })
    }
  })
})
