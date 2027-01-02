import { test, expect, signIn } from './fixtures'
import type { Page } from '@playwright/test'
import { mkdirSync, readFileSync } from 'node:fs'

/**
 * Partner Rewards for the company (docs/CHANNEL_NETWORK_PLAN.md phase F, packages A and J): the Super Admin
 * monitors the programme.
 *  - every tab opens, old links (?tab=members, ?tab=rules, ?tab=gifts) still land where they did;
 *  - the Overview tiles show the numbers the server works out from the ledger, after a sale and points added by hand,
 *    and the chart of points issued and redeemed has a table view;
 *  - Transactions lists the hand entry with its reason and who made it, filters, and gives a CSV of the same lines;
 *  - Reports lists the rewards reports and opens the Reports centre; a rupee value of a point is asked for, not guessed,
 *    and shows once the company sets it (in Settings);
 *  - the main dashboard has the two reward tiles;
 *  - at 390 px the tab bar scrolls (its tabs are 44 px tall) and no page scrolls sideways.
 *
 * Everything is made up. One sign-in (the Super Admin); the rest is the API with the same token.
 * Set RW1_SHOTS to a folder to keep the pictures.
 */

const SHOTS = process.env.RW1_SHOTS || ''
const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//
const stamp = String(Date.now()).slice(-6)
const REASON = `Anniversary bonus ${stamp}`
const COUPON = `RW1${stamp}`
const IN = (n: number) => n.toLocaleString('en-IN')

/** A picture for a person to look at. `plain` leaves out what is fixed to the window (the bar at the foot of a phone), which a whole-page picture would draw in the middle of the page. */
async function shot(page: Page, name: string, plain = false) {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  const hide = plain ? await page.addStyleTag({ content: '.fixed { visibility: hidden !important }' }) : null
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true })
  await hide?.evaluate((el) => (el as Element).remove())
}

/** The page scrolls sideways when its content is wider than the window. When it does, say which parts reach past the edge. */
async function noSideways(page: Page, what: string) {
  const { scroll, client, wide } = await page.evaluate(() => {
    const client = document.documentElement.clientWidth
    // A part inside something that scrolls or clips on its own (the tab bar, a wide table) is not what widens the page.
    const clipped = (el: Element) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX
        if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') return true
      }
      return false
    }
    const wide = Array.from(document.body.querySelectorAll('*'))
      .map((el) => ({ el, right: Math.round(el.getBoundingClientRect().right), width: el.getBoundingClientRect().width }))
      .filter((x) => x.width > 0 && x.right > client + 1 && !clipped(x.el))
      .sort((a, b) => b.right - a.right)
      .slice(0, 5)
      .map(({ el, right }) => `<${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? ` data-testid=${el.getAttribute('data-testid')}` : ''} class="${(el.getAttribute('class') || '').split(/\s+/).slice(0, 5).join(' ')}"> ends at ${right}px`)
    return { scroll: document.documentElement.scrollWidth, client, wide }
  })
  // Soft, so one page that is too wide does not hide the others: every such page is listed when the test ends.
  expect.soft(scroll, `${what} is ${scroll}px wide in a ${client}px window${wide.length ? `. Reaching past the edge: ${wide.join(' | ')}` : ''}`).toBeLessThanOrEqual(client + 1)
}

type Overview = {
  period: { issued: number; redeemed: number }
  now: { available: number; waiting: number; reserved: number; outstanding: number }
  partners: { distributors: { total: number }; dealers: { total: number } }
  allTime: { issued: number; redeemed: number }
  coupons: { active: number }
  gifts: { requests: number; direct: number }
}
type Series = { months: number; items: { month: string; issued: number; redeemed: number; takenBack: number }[]; totals: { issued: number } }
type Ledger = { items: { id: string; points: number; note: string; byName?: string; partner?: { name: string } }[]; total: number; totals: { in: number; out: number } }

test('the Super Admin monitors the programme: tabs, tiles, chart, transactions, reports, value of a point, dashboard tiles', async ({ browser, problems }) => {
  test.setTimeout(420_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  await ctx.route(FONTS, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
  const page = await ctx.newPage()
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 60_000 })
  await signIn(page, 'admin@demo.local')
  const headers = { authorization: (await authed).headers().authorization }
  // A connection the server closed while it sat idle is reset when the next request reuses it; a read (or a repeatable write) is asked again.
  const call = async <T,>(method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await page.request[method](`/api/v1${url}`, { headers, data })
        if (!res.ok()) throw new Error(`${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`)
        return (await res.json()).data as T
      } catch (e) {
        if (method === 'post' || attempt >= 3 || !/ECONNRESET|socket hang up/i.test(String(e))) throw e
      }
    }
  }
  void problems

  let before!: Overview
  let after!: Overview
  let partnerName = ''

  await test.step('set the programme up: on, a rule, a running coupon, a sale to a distributor, points by hand', async () => {
    await call('put', '/rewards/settings', { enabled: true, earnWhen: 'dispatched', pointValue: null })
    before = await call<Overview>('get', '/rewards/overview')
    const members = await call<{ items: { id: string; name: string; status: string }[] }>('get', '/rewards/members?kind=distributor&limit=50')
    const dist = members.items.find((m) => m.status === 'active') || members.items[0]
    partnerName = dist.name
    await call('post', '/rewards/rules', { name: `RW1 any product ${stamp}`, points: 10 })
    const day = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)
    const later = new Date(Date.now() + 5.5 * 3600_000 + 30 * 86400_000).toISOString().slice(0, 10)
    await call('post', '/rewards/coupons', { code: COUPON, name: `Coupon ${stamp}`, kind: 'amount', amount: 50, from: day, to: later })
    const product = await call<{ id: string }>('post', '/products', { name: `RW1 test camera ${stamp}`, sku: `RW1-${stamp}`, price: 3000, gstRate: 18, trackStock: true, openingStock: 20 })
    const sale = await call<{ id: string }>('post', '/partners/transfers', { buyerId: dist.id, lines: [{ productId: product.id, qty: 2, rate: 3000 }] })
    await call('post', `/partners/transfers/${sale.id}/dispatch`, {})
    await call('post', `/rewards/members/${dist.id}/adjust`, { points: 500, reason: REASON })
    after = await call<Overview>('get', '/rewards/overview')
    expect(after.now.outstanding - before.now.outstanding, 'the hand entry and the sale are outstanding').toBeGreaterThanOrEqual(500)
    expect(after.coupons.active - before.coupons.active, 'one more coupon is running').toBe(1)
  })

  await test.step('every tab opens, the tab bar names the twelve spec tabs that exist', async () => {
    await page.goto('/rewards')
    const bar = page.getByRole('tablist', { name: 'Partner Rewards' })
    await expect(bar).toBeVisible()
    const names = ['Overview', 'Reward points', 'Coupons', 'Gifts', 'Sales targets', 'Campaigns', 'Membership tiers', 'Redemption requests', 'Transactions', 'Reports', 'Settings']
    for (const n of names) await expect(bar.getByRole('tab', { name: n, exact: true })).toBeVisible()
    const opens: [string, () => Promise<void>][] = [
      ['Reward points', () => expect(page.getByLabel('Search members')).toBeVisible()],
      ['Coupons', () => expect(page.getByRole('heading', { name: 'Coupons', exact: true })).toBeVisible()],
      ['Gifts', () => expect(page.getByRole('radio', { name: 'Catalogue' })).toBeVisible()],
      ['Sales targets', () => expect(page.getByRole('heading', { name: 'Sales targets', exact: true })).toBeVisible()],
      ['Campaigns', () => expect(page.getByRole('heading', { name: 'Campaigns', exact: true })).toBeVisible()],
      ['Membership tiers', () => expect(page.getByTestId('tier-cards')).toBeVisible()],
      ['Redemption requests', () => expect(page).toHaveURL(/tab=orders/)],
      ['Transactions', () => expect(page.getByTestId('rewards-tx-summary')).toBeVisible()],
      ['Reports', () => expect(page.getByTestId('rewards-report-links')).toBeVisible()],
      ['Settings', () => expect(page.getByText('Partner Rewards on').first()).toBeVisible()],
      ['Overview', () => expect(page.getByTestId('rewards-tiles')).toBeVisible()],
    ]
    for (const [name, shown] of opens) {
      await bar.getByRole('tab', { name, exact: true }).click()
      await expect(bar.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
      await shown()
    }
    // Arrow keys move between tabs.
    await bar.getByRole('tab', { name: 'Overview', exact: true }).focus()
    await page.keyboard.press('ArrowRight')
    await expect(bar.getByRole('tab', { name: 'Reward points', exact: true })).toHaveAttribute('aria-selected', 'true')
    // Links made before the tabs were regrouped.
    await page.goto('/rewards?tab=members')
    await expect(bar.getByRole('tab', { name: 'Reward points', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByLabel('Search members')).toBeVisible()
    await page.goto('/rewards?tab=rules')
    await expect(page.getByRole('radio', { name: 'Point rules' })).toBeChecked()
    await page.goto('/rewards?tab=gifts')
    await expect(page.getByRole('radio', { name: 'Gift orders', exact: true })).toBeChecked()
  })

  await test.step('the Overview tiles are the numbers the server works out from the ledger', async () => {
    await page.goto('/rewards')
    const tiles = page.getByTestId('rewards-tiles')
    const tile = (label: string) => tiles.getByRole('link').filter({ hasText: label }).getByTestId('rewards-tile-value')
    const ov = await call<Overview>('get', '/rewards/overview')
    await expect(tile('Total distributors')).toHaveText(IN(ov.partners.distributors.total))
    await expect(tile('Total dealers')).toHaveText(IN(ov.partners.dealers.total))
    await expect(tile('Outstanding points')).toHaveText(IN(ov.now.outstanding))
    await expect(tile('Redeemed points')).toHaveText(IN(ov.allTime.redeemed))
    await expect(tile('Active coupons')).toHaveText(IN(ov.coupons.active))
    await expect(tile('Pending gift requests')).toHaveText(IN(ov.gifts.requests + ov.gifts.direct))
    expect(ov.now.outstanding).toBe(after.now.outstanding)
    await expect(tiles.getByRole('link').filter({ hasText: 'Outstanding points' })).toContainText(`${IN(ov.now.available)} available`)
    await expect(tiles.getByRole('link').filter({ hasText: 'Pending gift requests' })).toHaveAttribute('href', '/rewards?tab=orders')
    // "Members by tier" names no threshold (tiers can be reached on points or on purchases, and differ for distributors and dealers); it links to the tiers.
    const byTier = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Members by tier' }) })
    await expect(byTier.getByRole('link', { name: 'Membership tiers' })).toHaveAttribute('href', '/rewards?tab=tiers')
    await expect(byTier).not.toContainText(/from [\d,]+ points/)
    await shot(page, '1-overview')
  })

  await test.step('the chart of points issued and redeemed has a legend and a table, for 6 or 12 months', async () => {
    const chart = page.getByTestId('rewards-series-chart')
    await expect(chart).toBeVisible()
    await expect(chart.getByText('Points issued', { exact: true }).first()).toBeVisible()
    await expect(chart.getByText('Points redeemed', { exact: true }).first()).toBeVisible()
    await expect(page.getByRole('img', { name: /Points issued and redeemed for each of the last 6 months/ })).toBeVisible()
    await shot(page, '2-chart')
    await page.getByRole('radio', { name: 'Table' }).click()
    const table = page.getByTestId('rewards-series-table')
    await expect(table).toBeVisible()
    const series6 = await call<Series>('get', '/rewards/overview/series?months=6')
    await expect(table.getByRole('row')).toHaveCount(series6.items.length + 2) // the header, the months and the total
    const last = series6.items[series6.items.length - 1]
    const lastRow = table.getByRole('row').nth(series6.items.length)
    await expect(lastRow).toContainText(IN(last.issued))
    expect(last.issued, 'this month already has the 500 points added by hand').toBeGreaterThanOrEqual(500)
    await expect(table.getByRole('row').last()).toContainText(IN(series6.totals.issued))
    await shot(page, '3-chart-table')
    await page.getByRole('radio', { name: '12 months' }).click()
    const series12 = await call<Series>('get', '/rewards/overview/series?months=12')
    await expect(table.getByRole('row')).toHaveCount(series12.items.length + 2)
    await page.getByRole('radio', { name: 'Chart' }).click()
    await expect(page.getByRole('img', { name: /last 12 months/ })).toBeVisible()
  })

  await test.step('Transactions lists the hand entry with its reason and who made it, and filters and downloads the same lines', async () => {
    await page.getByRole('tab', { name: 'Transactions', exact: true }).click()
    const summary = page.getByTestId('rewards-tx-summary')
    const all = await call<Ledger>('get', '/rewards/ledger?page=1&limit=25')
    await expect(summary).toContainText(`${IN(all.total)} line`)
    await expect(summary).toContainText(`+${IN(all.totals.in)}`)
    await page.getByLabel('Search transactions').fill(REASON)
    const rows = page.getByRole('row').filter({ hasText: REASON })
    await expect(rows).toHaveCount(1)
    const mine = await call<Ledger>('get', `/rewards/ledger?q=${encodeURIComponent(REASON)}`)
    expect(mine.items).toHaveLength(1)
    await expect(rows).toContainText(partnerName)
    await expect(rows).toContainText('+500')
    await expect(rows).toContainText('By hand')
    await expect(rows).toContainText(`Reason: ${REASON}`)
    await expect(rows).toContainText(mine.items[0].byName || 'Done by')
    await expect(summary).toContainText('1 line')
    // No edit or delete on a line: a mistake is put right by a new entry.
    await expect(page.getByRole('button', { name: /edit|delete|remove/i }).filter({ hasText: /edit|delete/i })).toHaveCount(0)
    await shot(page, '4-transactions')
    // The file has the lines on the screen.
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'CSV file' }).click()
    const file = await (await download).path()
    const csv = readFileSync(file, 'utf8')
    expect(csv).toContain(REASON)
    expect(csv.split('\n').filter((l: string) => l.trim()).length, 'a header and the one line').toBe(2)
    // Filters: a kind of entry and points out leave no line of this hand entry.
    await page.getByLabel('Kind of entry').selectOption('earned')
    await expect(page.getByText('No transactions match')).toBeVisible()
    await page.getByLabel('Kind of entry').selectOption('')
    await page.getByLabel('Search transactions').fill('')
    await page.getByRole('radio', { name: 'Out', exact: true }).click()
    const out = await call<Ledger>('get', '/rewards/ledger?direction=out')
    await expect(summary).toContainText(`${IN(out.total)} line`)
  })

  await test.step('Reports lists the rewards reports and opens the Reports centre; the liability report asks for the value of a point', async () => {
    await page.getByRole('tab', { name: 'Reports', exact: true }).click()
    const links = page.getByTestId('rewards-report-links')
    for (const n of ['Points transactions', 'Outstanding reward liability', 'Reward cost', 'Campaign performance']) await expect(links.getByRole('link', { name: new RegExp(n) })).toBeVisible()
    await shot(page, '5-reports-tab')
    await links.getByRole('link', { name: /Outstanding reward liability/ }).click()
    await expect(page).toHaveURL(/network-reports\?r=liability/)
    await expect(page.getByText('Set the value of a point in Rewards settings to see rupees').first()).toBeVisible()
    await expect(page.getByRole('table').getByText(partnerName).first()).toBeVisible()
    await shot(page, '6-liability-no-value')
    await page.goto('/network-reports?r=points_tx')
    await expect(page.getByRole('table').getByText(REASON).first()).toBeVisible()
    await page.getByLabel('Kind of entry').selectOption('earned')
    await expect(page.getByText(REASON)).toHaveCount(0)
  })

  await test.step('the company sets the value of a point and the liability report shows rupees', async () => {
    await page.goto('/rewards?tab=settings')
    const field = page.getByLabel('One point is worth (₹)')
    await expect(field).toBeVisible()
    await expect(page.getByText('Not set. The reports show points only.')).toBeVisible()
    await field.fill('0.5')
    await page.getByRole('button', { name: 'Save the value' }).click()
    await expect(page.getByText('The value of a point is saved')).toBeVisible()
    await expect(page.getByText('The reports count each point as ₹0.50.')).toBeVisible()
    await shot(page, '7-settings-value')
    await page.goto('/network-reports?r=liability')
    await expect(page.getByText('Value of those points').first()).toBeVisible()
    await expect(page.getByText('A point is worth ₹0.50').first()).toBeVisible()
    const rupees = `₹${((after.now.outstanding * 50) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
    const now = await call<Overview>('get', '/rewards/overview')
    expect(now.now.outstanding).toBe(after.now.outstanding)
    await expect(page.getByText(rupees).first()).toBeVisible()
    await shot(page, '8-liability-value')
    await call('put', '/rewards/settings', { pointValue: null })
  })

  await test.step('the main dashboard has the two reward tiles, with the numbers of the server', async () => {
    const dash = await call<{ rewards?: { outstanding: number; activeCoupons: number } }>('get', '/partners/dashboard')
    expect(dash.rewards).toEqual({ outstanding: after.now.outstanding, activeCoupons: after.coupons.active })
    await page.goto('/dashboard')
    const out = page.getByRole('button').filter({ hasText: 'Outstanding reward points' }).first()
    await expect(out).toContainText(IN(after.now.outstanding))
    const coupons = page.getByRole('button').filter({ hasText: 'Active coupons' }).first()
    await expect(coupons).toContainText(IN(after.coupons.active))
    // The two tiles share a row and are as tall as a tile, not stretched to the chart beside them.
    const [ob, cb] = [await out.boundingBox(), await coupons.boundingBox()]
    expect(Math.abs((ob?.y ?? 0) - (cb?.y ?? 99999)), 'the two tiles are in one row').toBeLessThan(4)
    expect(cb?.height ?? 9999, 'a tile is not stretched').toBeLessThan(200)
    await out.scrollIntoViewIfNeeded()
    await shot(page, '9-dashboard-tiles')
    await out.click()
    await expect(page).toHaveURL(/\/rewards\?tab=points/)
  })

  await test.step('at 390 px the tab bar scrolls, its tabs are 44 px tall, and no page scrolls sideways', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/rewards')
    const bar = page.getByRole('tablist', { name: 'Partner Rewards' })
    await expect(bar).toBeVisible()
    // Wait for the figures: a page measured (or photographed) while it still shows its loading shapes proves nothing.
    await expect(page.getByTestId('rewards-tiles').getByTestId('rewards-tile-value')).toHaveCount(6)
    await expect(page.getByTestId('rewards-series-chart')).toBeVisible()
    await expect(page.locator('#rewards-panel [aria-busy="true"]')).toHaveCount(0)
    const box = await bar.getByRole('tab', { name: 'Overview', exact: true }).boundingBox()
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5)
    expect(await bar.evaluate((el) => el.scrollWidth > el.clientWidth), 'eleven tabs do not fit; the bar scrolls').toBe(true)
    await noSideways(page, 'Partner Rewards')
    await shot(page, '10-overview-390', true)
    for (const n of ['Reward points', 'Transactions', 'Reports', 'Settings', 'Coupons', 'Gifts', 'Redemption requests', 'Membership tiers']) {
      await bar.getByRole('tab', { name: n, exact: true }).scrollIntoViewIfNeeded()
      await bar.getByRole('tab', { name: n, exact: true }).click()
      await expect(bar.getByRole('tab', { name: n, exact: true })).toHaveAttribute('aria-selected', 'true')
      await expect(page.locator('#rewards-panel [aria-busy="true"]')).toHaveCount(0)
      await noSideways(page, n)
    }
    await bar.getByRole('tab', { name: 'Transactions', exact: true }).click()
    await expect(page.getByTestId('rewards-tx-summary')).toBeVisible()
    // On a phone each line is a card, not a row of a wide table.
    await expect(page.getByTestId('rewards-tx-cards')).toBeVisible()
    await expect(page.getByRole('table')).toHaveCount(0)
    await page.getByLabel('Search transactions').fill(REASON)
    await expect(page.getByTestId('rewards-tx-cards').getByRole('listitem')).toHaveCount(1)
    await expect(page.getByTestId('rewards-tx-cards')).toContainText(`Reason: ${REASON}`)
    await expect(page.getByTestId('rewards-tx-cards')).toContainText('+500')
    await noSideways(page, 'Transactions with a search')
    await page.getByLabel('Search transactions').fill('')
    await expect(page.getByTestId('rewards-tx-cards').getByRole('listitem')).not.toHaveCount(1)
    await shot(page, '11-transactions-390', true)
    await page.getByRole('tab', { name: 'Overview', exact: true }).click()
    await page.getByRole('radio', { name: 'Table' }).click()
    await expect(page.getByTestId('rewards-series-table')).toBeVisible()
    await noSideways(page, 'The chart as a table')
    await shot(page, '13-table-390', true)
    await page.getByRole('radio', { name: 'Chart' }).click()
    await expect(page.getByTestId('rewards-series-chart')).toBeVisible()
    await shot(page, '12-chart-390', true)
    await page.goto('/dashboard')
    await expect(page.getByRole('button').filter({ hasText: 'Active coupons' }).first()).toBeVisible()
    await noSideways(page, 'The dashboard')
  })

  await ctx.close()
})
