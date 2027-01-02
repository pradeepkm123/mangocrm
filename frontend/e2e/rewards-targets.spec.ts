import { test, expect, signIn, PASSWORD } from './fixtures'
import type { Page } from '@playwright/test'

/**
 * Sales targets beyond bonus points, and the Fraud monitoring report (docs/CHANNEL_NETWORK_PLAN.md phase F):
 *  - a target with a coupon reward and a period preset, one with a gift, a group target, and a payment
 *    collection target with a benefit, set in the dialog (the rules of group and collection are written there);
 *  - the dealer sees its targets and rewards in its portal;
 *  - Rewards > Reports opens Fraud monitoring, with its four sections and neutral words;
 *  - at 390 px the targets, the dialog, the report and the portal scroll no page sideways.
 * Rewards are given when a period ends, which a browser run cannot reach: backend tests cover that.
 * Made-up data, its own partners. Two sign-ins (the Super Admin and the dealer).
 */

const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//
const stamp = String(Date.now()).slice(-6)

const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
const TODAY = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)
const [Y, M] = [Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7))]
const Q = Math.floor((M - 1) / 3) * 3 + 1
const QUARTER = { from: ymd(Y, Q, 1), to: ymd(Y, Q + 2, new Date(Date.UTC(Y, Q + 2, 0)).getUTCDate()) }

async function noSideways(page: Page, what: string) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, `${what} is ${scroll}px wide in a ${client}px window`).toBeLessThanOrEqual(client + 1)
}

test('targets with coupon, gift, group and payment terms; the dealer sees them; the fraud report', async ({ browser }) => {
  test.setTimeout(300_000)
  const problems: string[] = []
  const open = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
    await ctx.route(FONTS, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
    const page = await ctx.newPage()
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
    page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) problems.push(`http ${r.status()} ${r.url()}`) })
    return page
  }

  const page = await open()
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 60_000 })
  await signIn(page, 'admin@demo.local')
  const headers = { authorization: (await authed).headers().authorization }
  const post = async <T,>(url: string, data: unknown): Promise<T> => {
    const res = await page.request.post(`/api/v1${url}`, { headers, data })
    if (!res.ok()) throw new Error(`POST ${url} → ${res.status()} ${await res.text()}`)
    return (await res.json()).data as T
  }

  const names = { dist: `RT Distributor ${stamp}`, dealer: `RT Dealer ${stamp}`, gift: `RT Speaker ${stamp}` }
  const dealerEmail = `rt.dealer.${stamp}@example.com`
  let token = ''
  await test.step('made-up partners, a gift and a dealer login', async () => {
    const partner = async (name: string, phone: string, kind: string) => {
      const c = await post<{ id: string }>('/customers', { name, company: name, phone })
      return post<{ id: string }>('/partners/network', { customerId: c.id, kind })
    }
    const dist = await partner(names.dist, `98${stamp}11`, 'distributor')
    const dealer = await partner(names.dealer, `98${stamp}22`, 'dealer')
    await post('/partners/links', { distributorId: dist.id, dealerId: dealer.id, creditDays: 15, creditLimit: 0, blockOverdue: false })
    await post('/rewards/gifts', { name: names.gift, points: 100, stock: 3 })
    const login = await post<{ devInviteLink: string }>(`/partners/network/${dealer.id}/logins`, { name: 'RT Dealer Person', email: dealerEmail })
    token = new URL(login.devInviteLink).searchParams.get('token')!
  })

  const dialog = page.getByRole('dialog')
  const start = async (partner: string, name: string) => {
    await page.getByRole('button', { name: 'New target' }).click()
    await dialog.getByRole('textbox', { name: 'Partners' }).fill(partner)
    await dialog.getByRole('button', { name: new RegExp(partner) }).click()
    await dialog.getByLabel('Name').fill(name)
  }
  const save = async (name: string) => {
    await dialog.getByRole('button', { name: 'Set target' }).click()
    await expect(dialog).toBeHidden()
    const row = page.getByRole('listitem').filter({ hasText: name })
    await expect(row).toBeVisible()
    return row
  }

  await test.step('a coupon for this quarter', async () => {
    await page.goto('/rewards?tab=targets')
    await start(names.dealer, `Coupon goal ${stamp}`)
    await dialog.getByLabel('Goal (₹)').fill('50000')
    await dialog.getByLabel('Period').selectOption('quarter')
    await expect(dialog.getByLabel('From')).toHaveValue(QUARTER.from)
    await expect(dialog.getByLabel('To')).toHaveValue(QUARTER.to)
    await dialog.getByRole('radio', { name: 'Coupon' }).click()
    await expect(dialog.getByRole('button', { name: 'Set target' })).toBeDisabled()
    await dialog.getByLabel('Percent off').fill('10')
    const row = await save(`Coupon goal ${stamp}`)
    await expect(row).toContainText('Coupon: 10% off, valid 30 days')
  })

  await test.step('a gift for this month', async () => {
    await start(names.dealer, `Gift goal ${stamp}`)
    await dialog.getByLabel('Goal (₹)').fill('20000')
    await dialog.getByLabel('Period').selectOption('month')
    await dialog.getByRole('radio', { name: 'Gift', exact: true }).click()
    await dialog.getByLabel('Gift', { exact: true }).selectOption({ label: `${names.gift} (3 in stock)` })
    const row = await save(`Gift goal ${stamp}`)
    await expect(row).toContainText(`Gift: ${names.gift}`)
  })

  await test.step('a group target: the rule is written, only distributors', async () => {
    await page.getByRole('button', { name: 'New target' }).click()
    await dialog.getByLabel('Counts').selectOption('group')
    await expect(dialog.getByText('count both times')).toBeVisible()
    await dialog.getByRole('textbox', { name: 'Partners' }).fill(names.dist)
    await dialog.getByRole('button', { name: new RegExp(names.dist) }).click()
    await dialog.getByLabel('Name').fill(`Group goal ${stamp}`)
    await dialog.getByRole('radio', { name: 'Units' }).click()
    await dialog.getByLabel('Goal (units)').fill('25')
    await dialog.getByLabel('Period').selectOption('year')
    await dialog.getByLabel('Bonus points').fill('400')
    const row = await save(`Group goal ${stamp}`)
    await expect(row).toContainText('Group purchases by units')
    await expect(row).toContainText('+400 points')
  })

  await test.step('payment collection: money only, with a benefit settled by hand', async () => {
    await start(names.dealer, `Collection goal ${stamp}`)
    await dialog.getByLabel('Counts').selectOption('collection')
    await expect(dialog.getByText('Only verified payments count')).toBeVisible()
    await expect(dialog.getByRole('radio', { name: 'Units' })).toHaveCount(0)
    await dialog.getByLabel('Goal (₹)').fill('10000')
    await dialog.getByLabel('Period').selectOption('month')
    await dialog.getByRole('radio', { name: 'Benefit' }).click()
    await expect(dialog.getByText('nothing is posted to any account')).toBeVisible()
    await dialog.getByLabel('Benefit (the partner sees it)').fill('A made-up weekend trip for two')
    const row = await save(`Collection goal ${stamp}`)
    await expect(row).toContainText('Payment collection')
    await expect(row).toContainText('Benefit: A made-up weekend trip for two')
    await page.getByRole('radio', { name: 'To settle' }).click()
    await expect(page.getByRole('listitem').filter({ hasText: `Collection goal ${stamp}` })).toHaveCount(0)
  })

  await test.step('the Fraud monitoring report, from Rewards > Reports', async () => {
    await page.goto('/rewards?tab=reports')
    await page.getByTestId('rewards-report-links').getByRole('link', { name: /Fraud monitoring/ }).click()
    await expect(page).toHaveURL(/network-reports\?r=reward_fraud/)
    await expect(page.getByText('Shared addresses').first()).toBeVisible()
    for (const heading of ['One delivery address on requests of different partners', 'Several gift requests in a short time', 'Points taken back several times', 'Large points adjustments by one person']) {
      await expect(page.getByText(heading).first()).toBeVisible()
    }
    await expect(page.getByText('nothing is blocked or changed').first()).toBeVisible()
  })

  await test.step('at 390 px nothing scrolls sideways', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await noSideways(page, 'The fraud report')
    await page.goto('/rewards?tab=targets')
    await expect(page.getByRole('listitem').filter({ hasText: `Collection goal ${stamp}` })).toBeVisible()
    await noSideways(page, 'Sales targets')
    await page.getByRole('button', { name: 'New target' }).click()
    await dialog.getByRole('radio', { name: 'Coupon' }).click()
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth), 'the dialog does not scroll sideways').toBeLessThanOrEqual(1)
  })

  await test.step('the dealer sees its targets and rewards', async () => {
    const dealer = await open()
    const res = await dealer.request.post('/api/v1/auth/accept-invite', { data: { token, password: PASSWORD } })
    expect(res.ok(), await res.text()).toBe(true)
    await dealer.context().clearCookies()
    await signIn(dealer, dealerEmail)
    await dealer.goto('/portal/rewards?tab=targets')
    const card = (name: string) => dealer.getByRole('listitem').filter({ hasText: name })
    await expect(card(`Coupon goal ${stamp}`)).toContainText('Coupon: 10% off')
    await expect(card(`Gift goal ${stamp}`)).toContainText(`Gift: ${names.gift}`)
    await expect(card(`Collection goal ${stamp}`)).toContainText('Money you pay for your purchases')
    await expect(card(`Collection goal ${stamp}`)).toContainText('Verified payments only')
    await expect(card(`Group goal ${stamp}`)).toHaveCount(0) // the distributor's, not the dealer's
    await dealer.setViewportSize({ width: 390, height: 844 })
    await noSideways(dealer, 'My Targets')
  })

  expect(problems, problems.join('\n')).toEqual([])
})
