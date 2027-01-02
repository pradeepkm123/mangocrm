import { test, expect, signIn } from './fixtures'
import type { Page } from '@playwright/test'

/**
 * Reward campaigns that choose their partners (rewards/audience.js and announce.js):
 *  - a new campaign narrowed to one city shows "This reaches 1 partner" before it is added, and the list says what narrows it;
 *  - its Partners window shows that partner, that it has no login to tell, and what became of the email asked for (whatever the
 *    organisation mail is set up as: sent, failed or not set up, never silently);
 *  - a campaign for all dealers reaches the demo dealer: its portal page lists it and its bell has the notice; the narrowed one
 *    is not there;
 *  - at 390 px the campaigns page and the window do not scroll sideways.
 *
 * Everything is made up. The Super Admin signs in once and the demo dealer once. Both campaigns are stopped at the end, and they
 * count only on a product made here, so no other spec's points change.
 */

const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//
const stamp = String(Date.now()).slice(-6)
const CITY = `Campnagar ${stamp}`
const PARTNER = `E2E Camp Dealer ${stamp}`
const FILTERED = `E2E filtered ${stamp}`
const OPEN = `E2E open ${stamp}`
const istDay = (n = 0) => new Date(Date.now() + 5.5 * 3600_000 + n * 86400_000).toISOString().slice(0, 10)

async function noSideways(page: Page, what: string) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, `${what} is ${scroll}px wide in a ${client}px window`).toBeLessThanOrEqual(client + 1)
}

test('a campaign reaches the partners chosen, tells them and shows what was sent', async ({ page, browser, problems }) => {
  test.setTimeout(240_000)
  void problems
  await page.route(FONTS, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 60_000 })
  await signIn(page, 'admin@demo.local')
  const headers = { authorization: (await authed).headers().authorization }
  const call = async <T,>(method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> => {
    const res = await page.request[method](`/api/v1${url}`, { headers, data })
    if (!res.ok()) throw new Error(`${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`)
    return (await res.json()).data as T
  }

  let product!: { id: string }
  const made: string[] = []
  await test.step('set up: the programme on, a product and a dealer in a city of its own', async () => {
    await call('put', '/rewards/settings', { enabled: true })
    product = await call('post', '/products', { name: `E2E campaign camera ${stamp}`, sku: `CMP-${stamp}`, price: 3000, gstRate: 18, trackStock: true, openingStock: 5 })
    const customer = await call<{ id: string }>('post', '/customers', { name: PARTNER, company: PARTNER, phone: `90000${stamp.slice(-5)}`, city: CITY, state: 'Teststate', email: `camp${stamp}@example.com` })
    await call('post', '/partners/network', { customerId: customer.id, kind: 'dealer' })
  })

  await test.step('a narrowed campaign: the count before it is added, then the list and its partners', async () => {
    await page.goto('/rewards?tab=campaigns')
    await page.getByRole('button', { name: 'New campaign' }).click()
    const dialog = page.getByRole('dialog', { name: 'New campaign' })
    await dialog.getByLabel('Name', { exact: true }).fill(FILTERED)
    await dialog.getByRole('radio', { name: 'Bonus a unit' }).click()
    await dialog.getByLabel('Points a unit').fill('5')
    await dialog.getByLabel(/Narrow it/).check()
    await dialog.getByRole('group', { name: 'City' }).getByRole('button', { name: CITY, exact: true }).click()
    await expect(dialog.getByText('This reaches 1 partner (0 distributors, 1 dealer)')).toBeVisible()
    await dialog.getByLabel('To', { exact: true }).fill(istDay(7))
    await dialog.getByLabel('Also email them when it starts').check()
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/v1/rewards/campaigns') && r.request().method() === 'POST')
    await dialog.getByRole('button', { name: 'Add campaign' }).click()
    const res = await saved
    expect(res.status()).toBe(201)
    made.push((await res.json()).data.id)
    await expect(page.getByText('Campaign added')).toBeVisible()

    const row = page.getByRole('listitem').filter({ hasText: FILTERED })
    await expect(row.getByText(`Only: ${CITY}`)).toBeVisible()
    await expect(row.getByText(/Reaches 1 partner/)).toBeVisible()
    await row.getByRole('button', { name: 'Partners' }).click()
    const who = page.getByRole('dialog', { name: `Partners of ${FILTERED}` })
    const line = who.getByRole('listitem').filter({ hasText: PARTNER })
    // The partners are told by a run that starts as the campaign is added: open it again until it has finished.
    await expect(async () => {
      await who.getByRole('button', { name: 'Close' }).first().click()
      await row.getByRole('button', { name: 'Partners' }).click()
      await expect(line.getByText('No login to tell')).toBeVisible({ timeout: 2_000 })
      await expect(line.getByText(/^Email (sent|failed|not set up)$/)).toBeVisible({ timeout: 2_000 })
    }).toPass({ timeout: 90_000 })

    await page.setViewportSize({ width: 390, height: 844 })
    await noSideways(page, 'The partners window')
    await who.getByRole('button', { name: 'Close' }).first().click()
    await noSideways(page, 'The campaigns tab')
    await page.setViewportSize({ width: 1280, height: 900 })
  })

  await test.step('a campaign for all dealers reaches the demo dealer, which is told in the app', async () => {
    const c = await call<{ id: string }>('post', '/rewards/campaigns', { name: OPEN, kind: 'bonus', points: 1, who: 'dealers', scope: 'product', productIds: [product.id], from: istDay(), to: istDay(7) })
    made.push(c.id)
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
    await ctx.route(FONTS, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
    const dealer = await ctx.newPage()
    const dealerAuthed = dealer.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 60_000 })
    await signIn(dealer, 'dealer@demo.local')
    const auth = { authorization: (await dealerAuthed).headers().authorization }
    await expect.poll(async () => {
      const res = await dealer.request.get('/api/v1/notifications', { headers: auth })
      return ((await res.json()).data.items as { title: string }[]).map((n) => n.title)
    }, { timeout: 90_000 }).toContain(`New campaign: ${OPEN}`)
    await dealer.goto('/portal/rewards')
    await expect(dealer.getByText(OPEN).first()).toBeVisible()
    await expect(dealer.getByText(FILTERED)).toHaveCount(0)
    await noSideways(dealer, 'The dealer’s rewards page')
    await ctx.close()
  })

  await test.step('stop both', async () => {
    for (const id of made) await call('post', `/rewards/campaigns/${id}/stop`)
  })
})
