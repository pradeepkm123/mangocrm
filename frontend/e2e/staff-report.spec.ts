import { test, expect, signIn } from './fixtures'
import type { Page, Response } from '@playwright/test'

/**
 * Staff report: the tiles, highlights and table show the API's figures for the dates picked, the
 * quick dates and the From / To fields change the request, History lists the person's events day by
 * day, Details (or the Staff picker) opens one person with the records behind their figures, and the
 * Sales & billing tab keeps the funnel. Every number is read from the API, never hardcoded.
 */

type Fig = {
  leads?: number; converted?: number; followups?: number
  quotations?: { n: number; value: number }; invoices?: { n: number; value: number }
  calls?: { n: number; minutes: number }
  servicesDone?: number; servicesOpen?: number
  collected?: { n: number; total: number; cash: number }
  visits?: number; km?: number
  travel?: { total: number }
}
type Row = Fig & { id: string; name: string; role: string }
type Leader = { id: string; name: string; value: number; sub: string } | null
type Report = {
  range: { from: string; to: string; today: string }
  columns: Record<string, boolean>
  rows: Row[]
  totals: Fig
  highlights: { converted?: Leader; calls?: Leader; collected?: Leader; services?: Leader }
}
type Person = { person: { id: string; name: string }; row: Row; services?: unknown[]; money?: unknown[]; docs?: unknown[]; attendance?: unknown[]; fieldDays?: unknown[]; leads?: unknown[] }
type History = { events: { day: string; text: string }[] }

const path = (r: Response) => new URL(r.url()).pathname
const isReport = (r: Response) => path(r) === '/api/v1/staff-report' && r.ok()
const inr = (paise = 0) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
const addDays = (s: string, n: number) => new Date(Date.parse(`${s}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`

async function reportFor(page: Page, act: () => Promise<unknown>) {
  const res = page.waitForResponse(isReport)
  await act()
  const r = await res
  return { data: (await r.json()).data as Report, query: new URL(r.url()).searchParams }
}

test('Staff report: figures from the API, quick dates, history by day, one person’s details and the sales tab', async ({ page, problems }) => {
  void problems
  test.setTimeout(120_000)
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const { data: month, query } = await reportFor(page, () => page.goto('/reports'))
  const h = { headers: { authorization: (await authed).headers().authorization } }
  const api = async <T,>(url: string) => (await (await page.request.get(url, h)).json()).data as T
  const today = month.range.today

  await test.step('this month by default, with the tiles and the highlights from the API', async () => {
    expect([query.get('from'), query.get('to')]).toEqual([`${today.slice(0, 7)}-01`, today])
    await expect(page.getByRole('heading', { name: 'Staff report', level: 1 })).toBeVisible()
    await expect(page.getByRole('button', { name: 'This month', exact: true })).toHaveAttribute('aria-pressed', 'true')
    const t = month.totals
    await expect(page.getByTestId('tile-leads')).toContainText(String(t.leads))
    await expect(page.getByTestId('tile-leads')).toContainText(`${t.converted} converted`)
    await expect(page.getByTestId('tile-quotations')).toContainText(inr(t.quotations!.value))
    await expect(page.getByTestId('tile-calls')).toContainText(`${t.calls!.minutes} min`)
    await expect(page.getByTestId('tile-services')).toContainText(`${t.servicesOpen} open now`)
    await expect(page.getByTestId('tile-collected')).toContainText(inr(t.collected!.total))
    await expect(page.getByTestId('tile-visits')).toContainText(`${t.km} km`)
    await expect(page.getByTestId('tile-travel')).toContainText(inr(t.travel!.total))
    const c = month.highlights.converted
    await expect(page.getByTestId('highlight-converted')).toContainText(c ? c.name : 'No leads won in these dates yet')
    if (month.highlights.calls) await expect(page.getByTestId('highlights')).toContainText(month.highlights.calls.sub)
  })

  await test.step('one row per person, busiest first, and a Total row', async () => {
    const table = page.getByTestId('staff-table')
    await expect(table.locator('tbody tr')).toHaveCount(month.rows.length)
    const first = month.rows[0]
    const row = page.getByTestId(`staff-row-${first.id}`)
    await expect(row).toContainText(first.name)
    await expect(row).toContainText(first.role)
    await expect(table.locator('tbody tr').first()).toContainText(first.name)
    await expect(page.getByTestId('staff-total')).toContainText(`Total · ${month.rows.length} people`)
    await expect(page.getByTestId('staff-total')).toContainText(inr(month.totals.collected!.total))
  })

  await test.step('the quick dates and the From field change the request and the address', async () => {
    const lastDay = addDays(`${today.slice(0, 7)}-01`, -1)
    const last = await reportFor(page, () => page.getByRole('button', { name: 'Last month', exact: true }).click())
    expect([last.query.get('from'), last.query.get('to')]).toEqual([`${lastDay.slice(0, 7)}-01`, lastDay])
    await expect(page).toHaveURL(new RegExp(`from=${lastDay.slice(0, 7)}-01&to=${lastDay}`))
    await expect(page.getByTestId('tile-leads')).toContainText(String(last.data.totals.leads))
    const day = await reportFor(page, () => page.getByRole('button', { name: 'Today', exact: true }).click())
    expect([day.query.get('from'), day.query.get('to')]).toEqual([today, today])
    const from = addDays(today, -3)
    const custom = await reportFor(page, () => page.getByLabel('From', { exact: true }).fill(from))
    expect([custom.query.get('from'), custom.query.get('to')]).toEqual([from, today])
    for (const p of ['Today', 'This week', 'This month', 'Last month']) await expect(page.getByRole('button', { name: p, exact: true })).toHaveAttribute('aria-pressed', 'false')
    // Back to this month: the figures already loaded show again.
    await page.getByRole('button', { name: 'This month', exact: true }).click()
    await expect(page.getByRole('button', { name: 'This month', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('staff-table').locator('tbody tr').first()).toContainText(month.rows[0].name)
  })

  // The busiest person this month: the demo gives them a history.
  const who = month.rows[0]
  const range = `from=${month.range.from}&to=${month.range.to}`

  await test.step('History lists the person’s events under one heading per day', async () => {
    const hist = await api<History>(`/api/v1/staff-report/people/${who.id}/history?${range}`)
    expect(hist.events.length).toBeGreaterThan(0)
    await page.getByRole('button', { name: `History of ${who.name}` }).click()
    const dialog = page.getByRole('dialog', { name: `${who.name} · history` })
    await expect(dialog).toBeVisible()
    const days = dialog.getByTestId('history-days')
    await expect(days.locator('section')).toHaveCount(new Set(hist.events.map((e) => e.day)).size)
    await expect(days.locator('li')).toHaveCount(hist.events.length)
    await expect(days.locator('li').first()).toContainText(hist.events[0].text)
    await expect(dialog.getByRole('button', { name: 'Print' })).toBeEnabled()
    await dialog.getByRole('button', { name: 'Close' }).first().click()
    await expect(dialog).toBeHidden()
  })

  await test.step('Details opens the person with the records behind their figures, and All staff goes back', async () => {
    const p = await api<Person>(`/api/v1/staff-report/people/${who.id}?${range}`)
    await page.getByRole('button', { name: `Details for ${who.name}` }).click()
    await expect(page).toHaveURL(new RegExp(`person=${who.id}`))
    await expect(page.getByTestId('person-heading')).toContainText(who.name)
    if (p.row.calls) await expect(page.getByTestId('ptile-calls')).toContainText(`${p.row.calls.minutes} min`)
    if (p.row.collected) await expect(page.getByTestId('ptile-collected')).toContainText(inr(p.row.collected.total))
    const sections: [string, unknown[] | undefined][] = [
      ['Services', p.services], ['Money collected', p.money], ['Invoices & quotations', p.docs], ['Attendance', p.attendance], ['Field days', p.fieldDays], ['Leads added', p.leads],
    ]
    for (const [title, list] of sections) if (list) await expect(page.getByRole('heading', { name: `${title} · ${list.length}`, exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'All staff' }).click()
    await expect(page.getByTestId('staff-table')).toBeVisible()
    await expect(page).not.toHaveURL(/person=/)
  })

  await test.step('the Staff picker opens a person too', async () => {
    const other = month.rows.find((r) => r.id !== who.id)!
    const res = page.waitForResponse((r) => path(r) === `/api/v1/staff-report/people/${other.id}` && r.ok())
    await page.getByLabel('Staff', { exact: true }).selectOption(other.id)
    const p = (await (await res).json()).data as Person
    await expect(page.getByTestId('person-heading')).toContainText(other.name)
    if (p.row.leads != null) await expect(page.getByTestId('ptile-leads')).toContainText(`${p.row.converted} won · ${plural(p.row.followups || 0, 'follow-up')}`)
    await page.getByLabel('Staff', { exact: true }).selectOption('')
    await expect(page.getByTestId('staff-table')).toBeVisible()
  })

  await test.step('the Sales & billing tab keeps the funnel and lead sources', async () => {
    const sales = page.waitForResponse((r) => path(r) === '/api/v1/reports' && r.ok())
    await page.getByRole('radio', { name: 'Sales & billing' }).click()
    await sales
    await expect(page).toHaveURL(/tab=sales/)
    await expect(page.getByRole('heading', { name: /Sales funnel/ })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Lead source analysis' })).toBeVisible()
  })
})
