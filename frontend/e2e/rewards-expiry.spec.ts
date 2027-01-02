import { test, expect, signIn } from './fixtures'
import type { Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * Point expiry and the early-payment bonus (docs/CHANNEL_NETWORK_PLAN.md phase F):
 *  - the Super Admin sets "Points expire after (months)" in Rewards > Settings (a number out of range is not saved);
 *  - adds an early-payment rule in Point rules;
 *  - sees "Expiring soon" on a member's sheet and the Points expiry report;
 *  - the dealer sees on its Rewards page when its points lapse (and the page does not scroll sideways on a phone).
 *
 * Everything is made up. The settings and the rule are put back at the end, so no other spec meets them.
 * Set RW_SHOTS to a folder to keep the pictures.
 */

const SHOTS = process.env.RW_SHOTS || ''
const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//
const stamp = String(Date.now()).slice(-6)
const RULE = `RW early payment ${stamp}`

async function shot(page: Page, name: string) {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true })
}

async function noSideways(page: Page, what: string) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, `${what} is ${scroll}px wide in a ${client}px window`).toBeLessThanOrEqual(client + 1)
}

type Settings = { enabled: boolean; earnWhen: 'paid' | 'dispatched'; expiryMonths: number | null }

test('points expiry and the early-payment bonus, for the company and the partner', async ({ browser, page, problems }) => {
  test.setTimeout(420_000)
  await page.context().route(FONTS, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))

  // The dealer signs in first: it says which partner it is.
  const dealerCtx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  await dealerCtx.route(FONTS, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
  const dealer = await dealerCtx.newPage()
  dealer.on('pageerror', (e) => problems.push(`dealer pageerror: ${e.message}`))
  dealer.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) problems.push(`dealer http ${r.status()} ${r.url()}`) })
  const meResponse = dealer.waitForResponse((r) => r.url().endsWith('/api/v1/auth/me') && r.ok())
  await signIn(dealer, 'dealer@demo.local')
  const partner = (await (await meResponse).json()).data.partner as { id: string; name: string }

  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 60_000 })
  await signIn(page, 'admin@demo.local')
  const headers = { authorization: (await authed).headers().authorization }
  const call = async <T,>(method: 'get' | 'post' | 'put' | 'patch', url: string, data?: unknown): Promise<T> => {
    const res = await page.request[method](`/api/v1${url}`, { headers, data })
    if (!res.ok()) throw new Error(`${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`)
    return (await res.json()).data as T
  }

  const before = await call<Settings>('get', '/rewards/settings')
  try {
    await call('put', '/rewards/settings', { enabled: true, expiryMonths: null })
    await call('post', `/rewards/members/${partner.id}/adjust`, { points: 250, reason: `Expiry check ${stamp}` })

    await test.step('Settings: months out of range are refused on screen; 12 is saved and kept', async () => {
      await page.goto('/rewards?tab=settings')
      const months = page.getByLabel('Points expire after (months)')
      await months.fill('3')
      await expect(page.getByRole('alert').filter({ hasText: 'from 6 to 120' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Save programme settings' })).toBeDisabled()
      await months.fill('12')
      await page.getByRole('button', { name: 'Save programme settings' }).click()
      await expect(page.getByText('Settings saved')).toBeVisible()
      await page.reload()
      await expect(page.getByLabel('Points expire after (months)')).toHaveValue('12')
      await expect(page.getByText(/start their months on the day this is switched on \(/)).toBeVisible()
      await shot(page, 'expiry-1-settings')
    })

    await test.step('Point rules: an early-payment rule', async () => {
      await page.goto('/rewards?tab=rules')
      await page.getByRole('button', { name: 'New rule' }).first().click()
      const dialog = page.getByRole('dialog', { name: 'New point rule' })
      await dialog.getByRole('radio', { name: 'Early payment' }).click()
      await dialog.getByLabel('Name').fill(RULE)
      await dialog.getByLabel('Bonus points').fill('50')
      await dialog.getByLabel('Paid within (days of the invoice)').fill('7')
      await dialog.getByRole('button', { name: 'Add rule' }).click()
      await expect(page.getByText('Rule added')).toBeVisible()
      const row = page.getByRole('listitem').filter({ hasText: RULE })
      await expect(row).toContainText('50 bonus for paying early')
      await expect(row).toContainText('within 7 days of its invoice')
      await shot(page, 'expiry-2-rule')
    })

    await test.step('the member sheet says what is expiring', async () => {
      await page.goto('/rewards?tab=members')
      await page.getByLabel('Search members').fill(partner.name)
      await page.getByRole('button', { name: partner.name, exact: true }).first().click()
      const box = page.getByTestId('member-expiry')
      await expect(box).toContainText('Expiring soon')
      await expect(box).toContainText('lapse after')
      await shot(page, 'expiry-3-member')
    })

    await test.step('the Points expiry report lists the partner', async () => {
      await page.goto('/network-reports?r=points_expiry')
      await expect(page.getByRole('columnheader', { name: 'Lapse within 30 days' })).toBeVisible()
      await expect(page.getByRole('row').filter({ hasText: partner.name }).first()).toBeVisible()
      await shot(page, 'expiry-4-report')
    })

    await test.step('the dealer sees when its points lapse', async () => {
      await dealer.goto('/portal/rewards')
      const note = dealer.getByTestId('expiring-soon')
      await expect(note).toContainText('Points expire 12 months after they are counted')
      await expect(note).toContainText('or they lapse')
      await noSideways(dealer, 'the partner Rewards page')
      await shot(dealer, 'expiry-5-portal')
    })
  } finally {
    const rules = await call<{ id: string; name: string }[]>('get', '/rewards/rules')
    for (const r of rules.filter((x) => x.name === RULE)) await call('patch', `/rewards/rules/${r.id}`, { active: false })
    await call('put', '/rewards/settings', { enabled: before.enabled, earnWhen: before.earnWhen, expiryMonths: before.expiryMonths })
    await dealerCtx.close()
  }
})
