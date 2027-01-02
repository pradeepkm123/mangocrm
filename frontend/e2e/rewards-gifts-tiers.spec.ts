import { test, expect, signIn } from './fixtures'
import type { Browser, Locator, Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * Gifts v2 and Membership tiers (docs/CHANNEL_NETWORK_PLAN.md phase F, packages F and D):
 *  - the company adds a gift with what it cost (staff only), a distributor asks for it, the company approves it, marks it packed (the partner
 *    sees "Being packed"), dispatches it with a carrier and a tracking number (the partner sees a link to the courier's page), and the partner
 *    confirms it arrived; the partner never sees the cost, and a gift that falls to the level the company set shows as low;
 *  - the Membership tiers tab shows every tier for distributors and for dealers, a tier can have its own figure for dealers, and a dealer sees
 *    its tier badge on its own Rewards page;
 *  - at 390 px none of these pages scrolls sideways.
 *
 * Everything is made up (a gift named "Steel flask", its cost). Three sign-ins: the Super Admin, a distributor, a dealer.
 * Set RW2_SHOTS to a folder to keep the pictures.
 */

const SHOTS = process.env.RW2_SHOTS || ''
const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//

async function person(browser: Browser, email: string) {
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

const api = async <T,>(who: Who, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> => {
  const res = await who.page.request[method](url, { headers: who.auth, data })
  if (!res.ok()) throw new Error(`${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`)
  return (await res.json()).data as T
}
const text = async (who: Who, url: string) => (await who.page.request.get(url, { headers: who.auth })).text()

async function shot(page: Page, name: string) {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true })
}

/** The page scrolls sideways when its content is wider than the window. */
async function noSideways(page: Page, what: string) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, `${what} is ${scroll}px wide in a ${client}px window`).toBeLessThanOrEqual(client + 1)
}

/** A box whose content is wider than the box has something cut off or scrolling sideways. */
async function fitsInside(box: Locator, what: string) {
  const { scroll, client } = await box.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
  expect(scroll, `${what} is ${scroll}px wide in a ${client}px box`).toBeLessThanOrEqual(client + 1)
}

const stamp = Date.now()
const GIFT = `Steel flask ${String(stamp).slice(-5)}`
const COST = 240.5 // ₹ each: 5 in stock are worth ₹1,202.50
const COST_TEXT = '240.50'
const STOCK_TEXT = '1,202.50'
const CARRIER = 'FedEx'
const TRACKING = '123456789012'

test('a gift with a cost goes from request to received, and the tiers tab shows distributors and dealers', async ({ browser }) => {
  test.setTimeout(420_000)
  const admin = await person(browser, 'admin@demo.local')
  const dist = await person(browser, 'distributor@demo.local')
  const dealer = await person(browser, 'dealer@demo.local')
  const a = admin.page
  const d = dist.page

  await test.step('the programme is on and the distributor has points to use', async () => {
    await api(admin, 'put', '/api/v1/rewards/settings', { enabled: true })
    const me = await api<{ partner: { id: string } }>(dist, 'get', '/api/v1/portal/me')
    await api(admin, 'post', `/api/v1/rewards/members/${me.partner.id}/adjust`, { points: 5000, reason: 'Points for the gift test' })
  })

  await test.step('staff add a gift with what it cost and a low-stock level', async () => {
    await a.goto('/rewards?tab=gifts')
    await a.getByRole('radio', { name: 'Catalogue' }).click()
    await a.getByRole('button', { name: /New gift/ }).first().click()
    const dialog = a.getByRole('dialog', { name: 'New gift' })
    await dialog.getByLabel('Name').fill(GIFT)
    await dialog.getByLabel('Points', { exact: true }).fill('100')
    await dialog.getByLabel('Opening stock').fill('5')
    await dialog.getByLabel('What it cost you (₹, each)').fill(String(COST))
    await dialog.getByLabel('Tell me when stock is at or below').fill('4')
    await shot(a, '1-new-gift')
    await dialog.getByRole('button', { name: 'Add gift' }).click()
    await expect(dialog).toBeHidden()
    const card = a.getByRole('listitem').filter({ hasText: GIFT })
    await expect(card).toContainText(`Cost ₹${COST_TEXT} each`)
    await expect(card).toContainText(`stock value ₹${STOCK_TEXT}`)
    await expect(a.getByTestId('gift-stock-value')).toContainText('Stock value')
    await shot(a, '2-catalogue')
  })

  await test.step('the distributor asks for it and never sees the cost', async () => {
    await d.goto('/portal/rewards?tab=gifts')
    const card = d.getByRole('listitem').filter({ hasText: GIFT })
    await expect(card).toBeVisible()
    await expect(card).toContainText('100 points')
    await expect(d.locator('body')).not.toContainText('Cost ₹')
    await expect(d.locator('body')).not.toContainText(COST_TEXT)
    await expect(d.locator('body')).not.toContainText('stock value')
    await card.getByRole('button', { name: 'Ask for it' }).click()
    const dialog = d.getByRole('dialog', { name: `Ask for ${GIFT}` })
    const ask = dialog.getByRole('button', { name: 'Ask for it' })
    // The partner's own address comes filled in; a demo partner without one fills it here.
    if (await ask.isDisabled()) {
      await dialog.getByLabel('Receiver').fill('Test Receiver')
      await dialog.getByLabel('Phone').fill('9876543210')
      await dialog.getByLabel('Address').fill('12 Test Street, Test Nagar')
    }
    await ask.click()
    await expect(d.getByRole('radio', { name: 'My Redemptions' })).toBeChecked()
    await expect(d.getByText('Waiting for approval')).toBeVisible()
    // Nothing the partner's screens or the API send has the cost, the stock value or the low-stock level.
    for (const url of ['/api/v1/portal/rewards/gifts', '/api/v1/portal/rewards/orders', '/api/v1/portal/rewards']) {
      const body = await text(dist, url)
      expect(body, url).not.toMatch(/purchaseCost|stockValue|lowStockAt|lowStockTold/)
    }
  })

  await test.step('staff see the low stock, approve, pack and dispatch', async () => {
    await a.goto('/rewards?tab=gifts')
    await a.getByRole('radio', { name: 'Catalogue' }).click()
    const card = a.getByRole('listitem').filter({ hasText: GIFT })
    await expect(card).toContainText('Stock is low')
    await a.getByRole('radio', { name: 'Gift orders', exact: true }).click()
    await a.getByRole('button', { name: new RegExp(GIFT) }).first().click()
    const sheet = a.getByRole('dialog').filter({ hasText: GIFT })
    await sheet.getByRole('button', { name: 'Approve' }).click()
    await expect(sheet.getByText('Approved', { exact: true })).toBeVisible()
    await sheet.getByRole('button', { name: 'Mark packed' }).click()
    await expect(sheet.getByText('Packed', { exact: true })).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Mark packed' })).toHaveCount(0)
    await shot(a, '3-packed')
  })

  await test.step('the distributor sees "Being packed"', async () => {
    await d.goto('/portal/rewards?tab=orders')
    await expect(d.getByText('Being packed').first()).toBeVisible()
    await shot(d, '4-partner-being-packed')
  })

  await test.step('staff dispatch it with a carrier and a tracking number', async () => {
    await a.getByRole('button', { name: 'Dispatch', exact: true }).first().click()
    const dialog = a.getByRole('dialog', { name: 'Dispatch the gift' })
    await dialog.getByLabel('Carrier (optional)').fill(CARRIER)
    await dialog.getByLabel('Tracking number (optional)').fill(TRACKING)
    await dialog.getByRole('button', { name: 'Dispatch', exact: true }).click()
    await expect(dialog).toBeHidden()
    const sheet = a.getByRole('dialog').filter({ hasText: GIFT })
    await expect(sheet.getByText('Dispatched', { exact: true })).toBeVisible()
    const link = sheet.getByRole('link', { name: `Open ${CARRIER}'s tracking page` })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('href', new RegExp(`fedex\\.com.*${TRACKING}`))
    await shot(a, '5-dispatched')
  })

  await test.step('the distributor follows the link, then confirms it arrived', async () => {
    await d.reload()
    await expect(d.getByText(`Sent by ${CARRIER}, tracking ${TRACKING}`)).toBeVisible()
    const link = d.getByRole('link', { name: `Open ${CARRIER}'s tracking page` })
    await expect(link).toHaveAttribute('href', new RegExp(`fedex\\.com.*${TRACKING}`))
    await expect(link).toHaveAttribute('rel', /noopener/)
    await d.getByRole('button', { name: 'I received it' }).click()
    await d.getByRole('dialog', { name: `Received ${GIFT}?` }).getByRole('button', { name: 'Yes, received' }).click()
    await expect(d.getByText('Delivered').first()).toBeVisible()
    await shot(d, '6-partner-delivered')
  })

  await test.step('the Membership tiers tab shows distributors and dealers, and a tier can differ for dealers', async () => {
    await a.goto('/rewards?tab=tiers')
    const cards = a.getByTestId('tier-cards')
    await expect(cards).toBeVisible()
    const first = cards.getByRole('listitem').first()
    await expect(first.getByTestId(/^tier-.*-distributor$/)).toContainText('Distributors')
    await expect(first.getByTestId(/^tier-.*-dealer$/)).toContainText('Dealers')
    await expect(first.getByTestId(/^tier-.*-dealer$/)).toContainText('From')
    await expect(a.getByTestId('close-distributor')).toBeVisible()
    await expect(a.getByTestId('close-dealer')).toBeVisible()
    await shot(a, '7-tiers')

    // Give the second tier its own starting points for dealers, half way to the next tier: the tab then shows it for dealers only.
    const row = a.getByTestId('tier-row-1')
    const name = await row.getByLabel('Tier 2 name').inputValue()
    const base = Number(await row.locator('input[type=number]').first().inputValue())
    const next = Number(await a.getByTestId('tier-row-2').locator('input[type=number]').first().inputValue())
    const own = Math.floor((base + next) / 2)
    expect(own).toBeGreaterThan(base)
    expect(own).toBeLessThan(next)
    await row.getByText('Different for distributors or dealers').click()
    await row.getByLabel(`${name} Dealers from points`).fill(String(own))
    await a.getByRole('button', { name: 'Save tiers' }).click()
    await expect(a.getByText('Membership tiers saved')).toBeVisible()
    const card = cards.getByRole('listitem').filter({ hasText: name }).first()
    await expect(card.getByTestId(/-dealer$/)).toContainText(own.toLocaleString('en-IN'))
    await expect(card.getByTestId(/-distributor$/)).toContainText(base.toLocaleString('en-IN'))
    await shot(a, '8-tiers-dealer-own')
  })

  await test.step('tiers can be reached on purchases in rupees', async () => {
    await a.goto('/rewards?tab=tiers')
    await a.getByRole('radio', { name: /Purchases in the last 12 months/ }).click()
    const rows = a.getByTestId(/^tier-row-/)
    const n = await rows.count()
    expect(n).toBeGreaterThanOrEqual(2)
    // Saving is refused until every tier has its purchases, and the words say why.
    await expect(a.getByTestId('tiers-problem')).toContainText('needs its purchases in ₹')
    await expect(a.getByRole('button', { name: 'Save tiers' })).toBeDisabled()
    for (let i = 0; i < n; i++) await rows.nth(i).locator('input[type=number]').nth(1).fill(String(i * 10_000))
    await expect(a.getByTestId('tiers-problem')).toHaveCount(0)
    await a.getByRole('button', { name: 'Save tiers' }).click()
    await expect(a.getByText('Membership tiers saved')).toBeVisible()
    await expect(a.getByTestId('tiers-basis')).toContainText('What a partner bought in the last 12 months')
    const cards = a.getByTestId('tier-cards').getByRole('listitem')
    await expect(cards.nth(1).getByTestId(/-distributor$/)).toContainText('₹10,000')
    await expect(cards.nth(1).getByTestId(/-dealer$/)).toContainText('₹10,000')
    await shot(a, '8b-tiers-rupees')
  })

  await test.step('the dealer sees its tier badge, counted on what it bought', async () => {
    await dealer.page.goto('/portal/rewards')
    await expect(dealer.page.getByTestId('tier-badge')).toContainText(/member$/)
    await expect(dealer.page.getByText(/of purchases in the last 12 months/)).toBeVisible()
    await shot(dealer.page, '9-dealer-badge')
  })

  await test.step('at 390 px nothing scrolls sideways', async () => {
    await a.setViewportSize({ width: 390, height: 844 })
    await a.goto('/rewards?tab=tiers')
    await expect(a.getByTestId('tier-cards')).toBeVisible()
    await a.getByTestId('tier-row-1').getByText('Different for distributors or dealers').scrollIntoViewIfNeeded()
    await noSideways(a, 'Membership tiers')
    await shot(a, '10-tiers-390')
    await a.goto('/rewards?tab=gifts')
    await a.getByRole('radio', { name: 'Catalogue' }).click()
    await expect(a.getByRole('listitem').filter({ hasText: GIFT })).toBeVisible()
    await noSideways(a, 'Gift catalogue')
    await a.getByRole('button', { name: /New gift/ }).first().click()
    const form = a.getByRole('dialog', { name: 'New gift' })
    await expect(form.getByLabel('What it cost you (₹, each)')).toBeVisible()
    await fitsInside(form, 'The new gift form')
    await shot(a, '11a-new-gift-390')
    await form.getByRole('button', { name: 'Cancel' }).click()
    await a.getByRole('radio', { name: 'Gift orders', exact: true }).click()
    // The list opens on the orders not delivered yet: this one is delivered.
    await a.getByLabel('State').selectOption({ label: 'All' })
    await a.getByRole('button', { name: new RegExp(GIFT) }).first().click()
    await expect(a.getByRole('dialog').filter({ hasText: GIFT }).getByText('Delivered', { exact: true })).toBeVisible()
    await noSideways(a, 'Gift order')
    await shot(a, '11-order-390')

    await d.setViewportSize({ width: 390, height: 844 })
    await d.goto('/portal/rewards?tab=orders')
    await expect(d.getByText(`Sent by ${CARRIER}, tracking ${TRACKING}`)).toBeVisible()
    await noSideways(d, 'The partner\'s gift orders')
    await shot(d, '12-partner-orders-390')
    await dealer.page.setViewportSize({ width: 390, height: 844 })
    await dealer.page.goto('/portal/rewards')
    await expect(dealer.page.getByTestId('tier-badge')).toBeVisible()
    await noSideways(dealer.page, 'The dealer\'s Rewards page')
  })

  await admin.ctx.close()
  await dist.ctx.close()
  await dealer.ctx.close()
})
