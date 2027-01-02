import { test, expect, signIn } from './fixtures'
import type { Browser, Locator, Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * Coupons v2 (docs/CHANNEL_NETWORK_PLAN.md phase F, package H):
 *  - the company makes a coupon it funds (code made for it), the distributor sees that the discount is paid back to it and agrees, its sale
 *    to its dealer is listed as waiting, then "To reimburse" once dispatched, staff mark it settled with a credit note number, and the
 *    distributor and the report show it; the dealer sees nothing of it;
 *  - the company makes a coupon partners buy with points: the dealer exchanges points for its own code (the no-refund rule is said before
 *    and after), a frozen account cannot, and stopping it unused gives the points back;
 *  - a coupon for full payment only is refused on the send-stock form while the sale is on credit, and accepted once it is paid in full;
 *  - at 390 px the coupon screens do not scroll sideways.
 *
 * Everything is made up. Three sign-ins: the Super Admin, the demo distributor, the demo dealer (a fresh demo stack).
 * Set CPN_SHOTS to a folder to keep the pictures.
 */

const SHOTS = process.env.CPN_SHOTS || ''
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
async function fitsInside(box: Locator, what: string) {
  const { scroll, client } = await box.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
  expect(scroll, `${what} is ${scroll}px wide in a ${client}px box`).toBeLessThanOrEqual(client + 1)
}

/** A date in India, `n` days from today, as a date input takes it. */
const day = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + n * 86_400_000))
const panel = (page: Page, title: string) => page.locator('section').filter({ has: page.getByRole('heading', { name: title }) })

const stamp = String(Date.now()).slice(-6)
const FUNDED = `Funded ${stamp}`
const OFFER = `Points offer ${stamp}`
const FULLONLY = `Paid now ${stamp}`
const REF = `CN-E2E-${stamp}`

/** Opens "New coupon", lets `fill` complete it, adds it and gives back the code the server made. */
async function newCoupon(page: Page, name: string, fill: (dialog: Locator) => Promise<void>) {
  await page.goto('/rewards?tab=coupons')
  await page.getByRole('button', { name: 'New coupon' }).click()
  const dialog = page.getByRole('dialog', { name: 'New coupon' })
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  await dialog.getByLabel('To', { exact: true }).fill(day(30))
  await fill(dialog)
  // The code is left empty: the server makes one.
  await expect(dialog.getByLabel('Code', { exact: true })).toHaveValue('')
  await dialog.getByRole('button', { name: 'Add coupon' }).click()
  await expect(dialog).toBeHidden()
  const added = page.getByText(/CPN-[A-Z0-9]{6} added/).last()
  await expect(added).toBeVisible()
  return (await added.innerText()).match(/CPN-[A-Z0-9]{6}/)![0]
}

test('a funded coupon is reimbursed, a points coupon is bought and given back, and full-payment coupons follow the sale', async ({ browser }) => {
  test.setTimeout(420_000)
  const admin = await person(browser, 'admin@demo.local')
  const dist = await person(browser, 'distributor@demo.local')
  const dealer = await person(browser, 'dealer@demo.local')
  const a = admin.page
  const d = dist.page
  const r = dealer.page

  // No second-person limit on points by hand (another spec may have set one), so the points arrive at once.
  await api(admin, 'put', '/api/v1/rewards/settings', { enabled: true, approvalLimit: null })
  const distId = (await api<{ partner: { id: string; name: string } }>(dist, 'get', '/api/v1/portal/me')).partner.id
  const dealerMe = (await api<{ partner: { id: string; name: string } }>(dealer, 'get', '/api/v1/portal/me')).partner
  const products = await api<{ id: string; sku: string }[]>(admin, 'get', '/api/v1/products?q=SMPS-10&limit=5')
  const psu = products.find((p) => p.sku === 'SMPS-10')!

  let code = ''
  await test.step('staff make a coupon the company funds, for distributors’ sales', async () => {
    code = await newCoupon(a, FUNDED, async (dialog) => {
      await dialog.getByRole('radio', { name: 'Amount off' }).click()
      await dialog.getByLabel('Amount off (₹)').fill('100')
      await dialog.getByRole('radio', { name: 'Distributors', exact: true }).click()
      await dialog.getByLabel('Funded by').selectOption('company')
      await shot(a, '1-new-funded-coupon')
    })
    await a.getByLabel('Search coupons').fill(code)
    const card = a.getByRole('listitem').filter({ hasText: FUNDED })
    await expect(card).toContainText('The company pays the discount on distributors’ sales')
  })

  let sale = { id: '', number: '' }
  await test.step('the distributor sees it is paid back, agrees, and sells to its dealer with it', async () => {
    await d.goto('/portal/rewards?tab=coupons')
    const row = panel(d, 'Coupons for your dealers').getByRole('listitem').filter({ hasText: FUNDED })
    await expect(row).toContainText('The company pays this discount back to you')
    await row.getByRole('button', { name: 'Agree' }).click()
    await expect(d.getByText(`Your bills take ${code} now`)).toBeVisible()
    await shot(d, '2-agreed')
    sale = await api<{ id: string; number: string }>(dist, 'post', '/api/v1/portal/trade/sales', { buyerId: dealerMe.id, lines: [{ productId: psu.id, qty: 1, rate: 1000 }], couponCode: code })
  })

  await test.step('it waits until the dispatch, then staff mark it settled with a credit note', async () => {
    await a.goto('/rewards?tab=coupons')
    const owed = panel(a, 'Coupon reimbursements')
    await owed.getByRole('radio', { name: 'Waiting' }).click()
    await expect(owed.getByRole('listitem').filter({ hasText: sale.number })).toContainText('Waiting for dispatch')
    await api(dist, 'post', `/api/v1/portal/trade/sales/${sale.id}/dispatch`, {})
    await a.reload()
    const line = owed.getByRole('listitem').filter({ hasText: sale.number })
    await expect(line).toContainText('company pays 100%')
    await expect(line).toContainText('₹100.00')
    await shot(a, '3-to-reimburse')
    await owed.getByRole('button', { name: `Mark settled: ${sale.number}` }).click()
    const dialog = a.getByRole('dialog', { name: /^Settle ₹100\.00 for / })
    await expect(dialog).toContainText('post anything to the books or GST')
    await expect(dialog.getByRole('button', { name: 'Mark settled' })).toBeDisabled()
    await dialog.getByLabel('Credit note number').fill(REF)
    await dialog.getByRole('button', { name: 'Mark settled' }).click()
    await expect(dialog).toBeHidden()
    await owed.getByRole('radio', { name: 'Settled', exact: true }).click()
    await expect(owed.getByRole('listitem').filter({ hasText: sale.number })).toContainText(`by credit note ${REF}`)
    await shot(a, '4-settled')
  })

  await test.step('the distributor and the report show it; the dealer sees nothing of it', async () => {
    await d.goto('/portal/rewards?tab=coupons')
    const owed = panel(d, 'What the company owes you for coupons')
    await expect(owed).toContainText(sale.number)
    await expect(owed).toContainText(`by credit note ${REF}`)
    await shot(d, '5-distributor-owed')
    await a.goto('/network-reports?r=coupon_reimb')
    await expect(a.getByText(`Credit note ${REF}`).first()).toBeVisible()
    await shot(a, '6-report')
    await r.goto('/portal/rewards?tab=coupons')
    await expect(r.getByRole('heading', { name: 'Your coupons' })).toBeVisible()
    await expect(r.getByRole('heading', { name: 'What the company owes you for coupons' })).toHaveCount(0)
    await expect(r.getByText(REF)).toHaveCount(0)
  })

  let bought = ''
  await test.step('staff make a coupon partners buy with points; the dealer buys one', async () => {
    await newCoupon(a, OFFER, async (dialog) => {
      await dialog.getByRole('radio', { name: 'Bought with points' }).click()
      await dialog.getByLabel('Points it costs').fill('50')
      await dialog.getByLabel('Days to use it once bought').fill('10')
      await dialog.getByRole('radio', { name: 'Amount off' }).click()
      await dialog.getByLabel('Amount off (₹)').fill('50')
      await dialog.getByLabel('For', { exact: true }).selectOption('dealers')
      await expect(dialog).toContainText('the points are not given back')
      await shot(a, '7-new-offer')
    })
    await api(admin, 'post', `/api/v1/rewards/members/${dealerMe.id}/adjust`, { points: 200, reason: 'Points for the coupon test' })
    await r.goto('/portal/rewards?tab=coupons')
    const offers = panel(r, 'Coupons you can buy with points')
    await expect(offers).toContainText('not given back if it ends unused')
    await offers.getByRole('listitem').filter({ hasText: OFFER }).getByRole('button', { name: 'Get for 50 points' }).click()
    const confirm = r.getByRole('dialog', { name: 'Use 50 points for a coupon?' })
    await expect(confirm).toContainText('the points are not given back')
    await confirm.getByRole('button', { name: 'Get coupon' }).click()
    const toast = r.getByText(/Your coupon PTS-[A-Z0-9]{6} is ready/)
    await expect(toast).toBeVisible()
    bought = (await toast.innerText()).match(/PTS-[A-Z0-9]{6}/)![0]
    const mine = panel(r, 'Your coupons').getByRole('listitem').filter({ hasText: bought })
    await expect(mine).toContainText('Bought with 50 points')
    await expect(mine).toContainText('they are not given back')
    await shot(r, '8-bought')
  })

  await test.step('a frozen account cannot buy', async () => {
    await api(admin, 'post', `/api/v1/rewards/members/${dealerMe.id}/freeze`, { reason: 'Coupon test' })
    await r.reload()
    const offer = panel(r, 'Coupons you can buy with points').getByRole('listitem').filter({ hasText: OFFER })
    await expect(offer.getByRole('button', { name: 'Get for 50 points' })).toBeDisabled()
    await expect(offer).toContainText('Your rewards are frozen by the company')
    await api(admin, 'post', `/api/v1/rewards/members/${dealerMe.id}/unfreeze`, { reason: 'Coupon test done' })
  })

  await test.step('stopping it unused gives the points back', async () => {
    await a.goto('/rewards?tab=coupons')
    await a.getByLabel('Search coupons').fill(bought)
    const card = a.getByRole('listitem').filter({ hasText: bought })
    await expect(card).toContainText(`Bought by ${dealerMe.name} for 50 points`)
    await expect(card.getByRole('button', { name: 'Edit' })).toHaveCount(0)
    await card.getByRole('button', { name: 'Stop' }).click()
    const confirm = a.getByRole('dialog', { name: `Stop ${bought}?` })
    await expect(confirm).toContainText('its 50 points go back')
    await confirm.getByRole('button', { name: 'Stop coupon' }).click()
    await expect(a.getByText(`${bought} stopped`)).toBeVisible()
    await r.reload()
    await expect(panel(r, 'Your coupons').getByRole('listitem').filter({ hasText: bought })).toContainText('the points are back')
  })

  await test.step('a full-payment coupon follows how the sale is paid', async () => {
    const full = await newCoupon(a, FULLONLY, async (dialog) => {
      await dialog.getByLabel('Percentage', { exact: true }).fill('5')
      await dialog.getByRole('radio', { name: 'Paid in full only' }).click()
    })
    await a.getByLabel('Search coupons').fill(full)
    await expect(a.getByRole('listitem').filter({ hasText: FULLONLY })).toContainText('Only for purchases paid in full')
    await a.goto('/partners?view=network')
    await a.getByRole('button', { name: 'Send stock' }).first().click()
    const send = a.getByRole('dialog', { name: 'Send stock to a partner' })
    await send.getByLabel('To', { exact: true }).selectOption(distId)
    await send.getByLabel('Search products').fill('SMPS-10')
    await send.getByRole('button', { name: /SMPS Power Supply/ }).click()
    await send.getByLabel('Pay by').fill(day(10))
    await send.getByLabel('Coupon code').fill(full)
    await send.getByRole('button', { name: 'Apply' }).click()
    await expect(send.getByText(/only for purchases paid in full/).first()).toBeVisible()
    await send.getByRole('radio', { name: 'Full payment' }).click()
    await expect(send.getByText(/off before GST\. Total/)).toBeVisible()
    await shot(a, '9-full-payment-coupon')
    await send.getByRole('button', { name: 'Cancel' }).click()
  })

  await test.step('at 390 px nothing scrolls sideways', async () => {
    await a.setViewportSize({ width: 390, height: 844 })
    await a.goto('/rewards?tab=coupons')
    await expect(a.getByRole('heading', { name: 'Coupon reimbursements' })).toBeVisible()
    await noSideways(a, 'Coupons')
    await shot(a, '10-coupons-390')
    await a.getByRole('button', { name: 'New coupon' }).click()
    const form = a.getByRole('dialog', { name: 'New coupon' })
    await form.getByRole('radio', { name: 'Distributors', exact: true }).click()
    await form.getByRole('radio', { name: 'Bought with points' }).click()
    await fitsInside(form, 'The new coupon form')
    await shot(a, '11-new-coupon-390')
    await form.getByRole('button', { name: 'Cancel' }).click()
    for (const [who, page] of [['distributor', d], ['dealer', r]] as const) {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto('/portal/rewards?tab=coupons')
      await expect(page.getByRole('heading', { name: 'Your coupons' })).toBeVisible()
      await noSideways(page, `The ${who}'s coupons`)
      await shot(page, `12-${who}-390`)
    }
  })

  await admin.ctx.close()
  await dist.ctx.close()
  await dealer.ctx.close()
})
