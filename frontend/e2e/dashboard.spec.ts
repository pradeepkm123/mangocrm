import { test, expect, signIn } from './fixtures'
import type { Page } from '@playwright/test'

/**
 * The dashboard's Service desk, read-only: these tests look and click but create or change nothing.
 * Numbers on screen are checked against the API response the page itself loaded, never hardcoded.
 */

type Crew = { id: string; name: string; openAsTech: number; openAsHelper: number }
type Desk = {
  month: string
  tiles: Record<string, number>
  openNow: { status: string; n: number }[]
  latest: { id: string; ticketNo: number; technician?: string | null }[]
  collected?: { today: number; payments: number; customers: number }
  paymentsToday?: { customer: { name: string } | null }[]
  crew?: { month: string; rows: Crew[] }
}

const isDesk = (url: string) => /\/api\/v1\/dashboard\/service-desk(\?|$)/.test(url)

/** Opens the dashboard and returns the Service desk payload the page rendered from. */
async function openDesk(page: Page) {
  const res = page.waitForResponse((r) => isDesk(r.url()) && r.ok())
  await page.goto('/dashboard')
  const desk = (await (await res).json()).data as Desk
  const section = page.getByRole('region', { name: 'Service desk' })
  await expect(section).toBeVisible()
  return { desk, section }
}

test.describe('dashboard service desk', () => {
  test('shows live tiles, charts, money and the latest tickets', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    const { desk, section } = await openDesk(page)

    // Tiles carry the API's numbers.
    await expect(section.getByRole('link', { name: `Not assigned: ${desk.tiles.notAssigned}` })).toBeVisible()
    await expect(section.getByRole('link', { name: `Open jobs: ${desk.tiles.openJobs}` })).toBeVisible()
    await expect(section.getByRole('link', { name: `Awaiting payment: ${desk.tiles.awaitingPayment}` })).toBeVisible()

    // Charts are present and named.
    await expect(section.getByRole('img', { name: /^Tickets opened and finished per day over the last 14 days/ })).toBeVisible()
    const openTotal = desk.openNow.reduce((s, x) => s + x.n, 0)
    await expect(section.getByRole('img', { name: `Open tickets by status, ${openTotal} in all` })).toBeVisible()
    await expect(section.getByRole('img', { name: /^Tickets by issue type/ })).toBeVisible()

    // The owner sees money: the emphasised tile, the 14-day chart and today's payments.
    expect(desk.collected, 'the owner can see payments').toBeTruthy()
    await expect(section.getByRole('link', { name: /^Collected today: / })).toBeVisible()
    await expect(section.getByRole('img', { name: /^Money collected per day over the last 14 days/ })).toBeVisible()
    await expect(section.getByRole('meter', { name: 'Service charges paid' })).toBeVisible()
    const firstPayer = desk.paymentsToday?.[0]?.customer?.name
    if (firstPayer) await expect(section.getByText(firstPayer).first()).toBeVisible()

    // Latest tickets: one card per ticket the API returned.
    for (const t of desk.latest) await expect(section.getByRole('button', { name: `Details of ticket #${t.ticketNo}` })).toBeVisible()

    // The old services KPI row and panels left Business overview: each heading exists once, inside the desk.
    await expect(page.getByRole('heading', { name: 'Technician workload' })).toHaveCount(1)
    await expect(section.getByRole('heading', { name: 'Technician workload' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Tickets by type' })).toHaveCount(0)
  })

  test("a technician's row opens their open jobs, and the month can be changed", async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    const { desk, section } = await openDesk(page)
    expect(desk.crew?.rows.length, 'the demo has technicians').toBeGreaterThan(0)
    const busiest = [...desk.crew!.rows].sort((a, b) => b.openAsTech + b.openAsHelper - (a.openAsTech + a.openAsHelper))[0]

    const member = page.waitForResponse((r) => r.url().includes(`/api/v1/dashboard/service-desk/crew/${busiest.id}`) && r.ok())
    await section.getByRole('table').filter({ hasText: 'As technician' }).getByRole('button', { name: new RegExp(`^${busiest.name}`) }).click()
    const jobs = (await (await member).json()).data.openJobs as { ticketNo: number }[]

    const dialog = page.getByRole('dialog', { name: new RegExp(busiest.name) })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('As technician')).toBeVisible()
    await expect(dialog.getByText('As helper')).toBeVisible()
    await expect(dialog.getByText(`Open jobs now · ${jobs.length}`)).toBeVisible()
    expect(jobs.length).toBe(busiest.openAsTech + busiest.openAsHelper)
    for (const j of jobs) await expect(dialog.getByRole('button', { name: new RegExp(`^#${j.ticketNo} · `) })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    // Previous month: the table reloads for that month; the next-month button is off for the current month.
    const [y, m] = desk.month.split('-').map(Number)
    const prev = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}`
    const reload = page.waitForResponse((r) => isDesk(r.url()) && r.url().includes(`month=${prev}`) && r.ok())
    await expect(section.getByRole('button', { name: 'Next month' })).toBeDisabled()
    await section.getByRole('button', { name: 'Previous month' }).click()
    expect((await (await reload).json()).data.crew.month).toBe(prev)
    await expect(section.getByRole('button', { name: 'Next month' })).toBeEnabled()
  })

  test("tickets open in the quick-view panel from the latest cards and from a technician's jobs", async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    const { desk, section } = await openDesk(page)

    // A latest-ticket card opens the panel over the dashboard; closing it stays on the dashboard.
    const first = desk.latest[0]
    await section.getByRole('button', { name: `Details of ticket #${first.ticketNo}` }).click()
    const panel = page.getByRole('dialog', { name: `Ticket #${first.ticketNo}` })
    await expect(panel).toBeVisible()
    await expect(panel.getByRole('link', { name: 'Open full page' })).toHaveAttribute('href', `/services/${first.id}`)
    await expect(panel.getByRole('region', { name: 'Ticket chat' })).toBeVisible()
    await panel.getByRole('button', { name: 'Close' }).first().click()
    await expect(panel).toBeHidden()
    await expect(page).toHaveURL(/\/dashboard$/)

    // "Unassigned · tap to assign" opens the panel with the Assign section in view.
    const unassigned = desk.latest.find((t) => !t.technician)
    if (unassigned) {
      await section.getByRole('button', { name: 'Unassigned · tap to assign' }).first().click()
      const p2 = page.getByRole('dialog', { name: /^Ticket #\d+$/ })
      const assign = p2.getByRole('region', { name: 'Assign' })
      await expect(assign).toBeInViewport()
      await expect(assign.getByLabel('Technician', { exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(p2).toBeHidden()
    } else test.info().annotations.push({ type: 'note', description: 'no unassigned ticket among the latest five' })

    // A job in a technician's pop-up opens the same panel, and the pop-up closes.
    const busiest = [...desk.crew!.rows].sort((a, b) => b.openAsTech + b.openAsHelper - (a.openAsTech + a.openAsHelper))[0]
    const member = page.waitForResponse((r) => r.url().includes(`/api/v1/dashboard/service-desk/crew/${busiest.id}`) && r.ok())
    await section.getByRole('table').filter({ hasText: 'As technician' }).getByRole('button', { name: new RegExp(`^${busiest.name}`) }).click()
    const job = ((await (await member).json()).data.openJobs as { ticketNo: number }[])[0]
    const crew = page.getByRole('dialog', { name: new RegExp(busiest.name) })
    await crew.getByRole('button', { name: new RegExp(`^#${job.ticketNo} · `) }).click()
    await expect(crew).toBeHidden()
    await expect(page.getByRole('dialog', { name: `Ticket #${job.ticketNo}` })).toBeVisible()
  })

  test('a technician gets the desk without money or crew, and cannot open the crew view', async ({ page, problems }) => {
    void problems
    // The demo technician has no dashboard page, so this is checked on the API with their own session.
    const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
    await signIn(page, 'tech@demo.local')
    const authorization = (await authed).headers().authorization
    const desk = await page.request.get('/api/v1/dashboard/service-desk', { headers: { authorization } })
    expect(desk.status()).toBe(200)
    const data = (await desk.json()).data
    expect(Object.keys(data)).toEqual(expect.arrayContaining(['tiles', 'tickets14', 'openNow', 'issueTypes', 'workload', 'latest']))
    for (const key of ['collected', 'money14', 'paymentsToday', 'serviceCharges', 'crew']) expect(data, key).not.toHaveProperty(key)
    const me = await page.request.get('/api/v1/auth/me', { headers: { authorization } })
    const id = (await me.json()).data.user.id as string
    const crew = await page.request.get(`/api/v1/dashboard/service-desk/crew/${id}`, { headers: { authorization } })
    expect(crew.status()).toBe(403)
  })
})

test.describe('Payments received today keeps a proper height', () => {
  test('beside the chart it is as tall as the chart and the collection bar together, and a long list scrolls inside it', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    const { desk } = await openDesk(page)
    const rows = desk.paymentsToday?.length ?? 0
    const list = page.getByRole('region', { name: /Payments received today, latest first/ })
    await list.scrollIntoViewIfNeeded()
    const card = list.locator('xpath=ancestor::section[1]')
    const bottomOf = async (name: RegExp | string) => {
      const box = await page.getByRole('heading', { name }).locator('xpath=ancestor::section[1]').boundingBox()
      return box!.y + box!.height
    }
    const cardBox = (await card.boundingBox())!
    // The card ends where the left column ends (the chart and the collection bar), not rows-long below it.
    expect(Math.abs(cardBox.y + cardBox.height - (await bottomOf('Payment collection')))).toBeLessThanOrEqual(2)
    const { scrollH, clientH } = await list.evaluate((el) => ({ scrollH: el.scrollHeight, clientH: el.clientHeight }))
    if (rows > 8) {
      // The demo has a long day of payments: the list is taller than the card and scrolls inside it, reachable from the keyboard.
      expect(scrollH).toBeGreaterThan(clientH)
      await list.focus()
      await page.keyboard.press('End')
      await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    }
    // On a phone the cards stack: the list is capped at about nine rows instead of running the whole day down the page.
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(async () => (await list.boundingBox())?.height ?? 0).toBeLessThanOrEqual(420)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })
})
