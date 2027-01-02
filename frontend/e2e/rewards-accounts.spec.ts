import { test, expect, signIn, PASSWORD } from './fixtures'
import type { Browser, Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * The company's hand on partners' points (docs/CHANNEL_NETWORK_PLAN.md phase F):
 *  - the Super Admin sets "hand adjustments above 500 points need a second person" and gives points to two partners at once;
 *  - an adjustment above the limit waits: the person who asked cannot approve it, a second person (a made-up role that may
 *    approve rewards) does;
 *  - a hand line is reversed once from the points history;
 *  - a frozen dealer sees why on its own Rewards page and cannot ask for gifts, until it is unfrozen;
 *  - the partner's tabs carry their names, and at 390 px nothing scrolls sideways.
 *
 * Everything is made up (the reasons, a role and a user "Second Approver"). Three sign-ins. The limit and the programme's
 * switch are put back at the end. Set RWA_SHOTS to a folder to keep the pictures.
 */

const SHOTS = process.env.RWA_SHOTS || ''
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

const stamp = String(Date.now()).slice(-6)
const BULK_WHY = `Festival bonus ${stamp}`
const BIG_WHY = `Year-end bonus ${stamp}`

test('bulk points, a second approver, a reversal and a freeze', async ({ browser }) => {
  test.setTimeout(420_000)
  const admin = await person(browser, 'admin@demo.local')
  const dealer = await person(browser, 'dealer@demo.local')
  const a = admin.page
  const d = dealer.page

  const me = await api<{ partner: { id: string; name: string } }>(dealer, 'get', '/api/v1/portal/me')
  const dealerName = me.partner.name
  const distributors = await api<{ items: { id: string; name: string; status: string }[] }>(admin, 'get', '/api/v1/rewards/members?kind=distributor&limit=100')
  const distName = distributors.items.find((m) => m.status === 'active')!.name
  const before = await api<{ enabled: boolean; approvalLimit: number | null }>(admin, 'get', '/api/v1/rewards/settings')
  await api(admin, 'put', '/api/v1/rewards/settings', { enabled: true, approvalLimit: null })
  // An earlier run that stopped half way may have left the dealer frozen (a refusal here only says it is not).
  await a.request.post(`/api/v1/rewards/members/${me.partner.id}/unfreeze`, { headers: admin.auth, data: { reason: 'Left from an earlier run' } })

  const openDealer = async () => {
    await a.goto('/rewards?tab=points')
    await a.getByLabel('Search members').fill(dealerName)
    await a.getByRole('table').getByRole('button', { name: dealerName, exact: true }).click()
    const sheet = a.getByRole('dialog', { name: dealerName })
    await expect(sheet.getByRole('button', { name: /Freeze rewards|Unfreeze rewards/ })).toBeVisible()
    return sheet
  }

  try {
    await test.step('the Super Admin sets the limit for a second person', async () => {
      await a.goto('/rewards?tab=settings')
      await a.getByLabel('Hand adjustments above (points) need a second person').fill('500')
      await a.getByRole('button', { name: 'Save the limit' }).click()
      await expect(a.getByText('Saved: above 500 points a second person decides')).toBeVisible()
      await shot(a, '1-limit')
    })

    await test.step('points are given to two chosen partners at once', async () => {
      await a.goto('/rewards?tab=points')
      for (const name of [dealerName, distName]) {
        await a.getByLabel('Search members').fill(name)
        await a.getByRole('checkbox', { name: `Tick ${name}`, exact: true }).check()
      }
      await a.getByRole('button', { name: 'Bulk points (2)' }).click()
      const form = a.getByRole('dialog', { name: 'Bulk points' })
      await form.getByLabel('Points each').fill('47')
      await form.getByLabel('Reason').fill(BULK_WHY)
      await form.getByRole('button', { name: 'Add points' }).click()
      await a.getByRole('dialog', { name: 'Add 47 points to 2 chosen partners?' }).getByRole('button', { name: 'Add points' }).click()
      const result = a.getByTestId('bulk-results')
      await expect(result.getByRole('listitem').filter({ hasText: dealerName })).toContainText('Done')
      await expect(result.getByRole('listitem').filter({ hasText: distName })).toContainText('Done')
      await shot(a, '2-bulk-result')
      await a.getByRole('dialog', { name: /^Batch BP-/ }).getByRole('button', { name: 'Close' }).last().click()
    })

    await test.step('above the limit the points wait, and the person who asked cannot approve', async () => {
      const sheet = await openDealer()
      await sheet.getByLabel('Points', { exact: true }).fill('611')
      await sheet.getByLabel('Reason', { exact: true }).fill(BIG_WHY)
      await expect(sheet.getByText('another person with the approve right must approve it')).toBeVisible()
      await sheet.getByRole('button', { name: 'Add points' }).click()
      await expect(a.getByText('Above the limit: it waits for a second person')).toBeVisible()
      await a.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      const row = a.getByTestId('point-approvals').getByRole('listitem').filter({ hasText: BIG_WHY })
      await expect(row).toContainText('+611 points')
      await expect(row.getByRole('button', { name: /^Approve/ })).toHaveCount(0)
      await expect(row.getByRole('button', { name: /^Withdraw/ })).toBeVisible()
      await shot(a, '3-waiting')
    })

    await test.step('the person who asked can take a request back', async () => {
      const sheet = await openDealer()
      await sheet.getByLabel('Points', { exact: true }).fill('612')
      await sheet.getByLabel('Reason', { exact: true }).fill(`Asked by mistake ${stamp}`)
      await sheet.getByRole('button', { name: 'Add points' }).click()
      await expect(sheet.getByLabel('Reason', { exact: true })).toHaveValue('')
      await a.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      const row = a.getByTestId('point-approvals').getByRole('listitem').filter({ hasText: `Asked by mistake ${stamp}` })
      await row.getByRole('button', { name: /^Withdraw/ }).click()
      await a.getByRole('dialog', { name: /^Withdraw your request for \+612 points/ }).getByRole('button', { name: 'Withdraw', exact: true }).click()
      await expect(a.getByText('Withdrawn: nothing changed')).toBeVisible()
      await expect(row).toHaveCount(0)
    })

    await test.step('a second person approves it', async () => {
      const role = await api<{ id?: string; _id?: string }>(admin, 'post', '/api/v1/roles', { name: `Points approver ${stamp}`, permissions: ['rewards.view', 'rewards.approve'] })
      const email = `points.approver.${stamp}@example.com`
      await api(admin, 'post', '/api/v1/users', { name: 'Second Approver', email, roleId: role.id ?? role._id, password: PASSWORD })
      const other = await person(browser, email)
      await other.page.goto('/rewards?tab=points')
      const row = other.page.getByTestId('point-approvals').getByRole('listitem').filter({ hasText: BIG_WHY })
      await row.getByRole('button', { name: /^Approve/ }).click()
      await other.page.getByRole('dialog', { name: /^Approve \+611 points/ }).getByRole('button', { name: 'Approve', exact: true }).click()
      await expect(other.page.getByText('Approved: the points have moved')).toBeVisible()
      await expect(row).toHaveCount(0)
      await shot(other.page, '4-approved')
      await other.ctx.close()
    })

    await test.step('a hand line is reversed once from the points history', async () => {
      const sheet = await openDealer()
      const line = sheet.getByRole('listitem').filter({ hasText: 'Points added by the company' }).filter({ hasText: /\+47(?![\d,])/ }).first()
      await line.getByRole('button').first().click()
      await expect(line).toContainText(BULK_WHY)
      await line.getByRole('button', { name: 'Reverse this line' }).click()
      const ask = a.getByRole('dialog', { name: 'Reverse the line of +47 points?' })
      await ask.getByLabel(/Why/).fill('Given by mistake')
      await ask.getByRole('button', { name: 'Reverse', exact: true }).click()
      await expect(sheet.getByRole('listitem').filter({ hasText: 'Reversal of: Points added by the company' }).first()).toBeVisible()
      await expect(line.getByText('Reversed', { exact: true })).toBeVisible()
      await expect(line.getByRole('button', { name: 'Reverse this line' })).toHaveCount(0)
      await shot(a, '5-reversed')
    })

    await test.step('the dealer is frozen and sees why', async () => {
      const sheet = await openDealer()
      await sheet.getByRole('button', { name: 'Freeze rewards' }).click()
      const ask = a.getByRole('dialog', { name: `Freeze the rewards of ${dealerName}?` })
      await ask.getByLabel(/Why/).fill(`Account under review ${stamp}`)
      await ask.getByRole('button', { name: 'Freeze', exact: true }).click()
      await expect(sheet.getByTestId('member-frozen')).toContainText('Account under review')
      await sheet.getByLabel('Points', { exact: true }).fill('5')
      await expect(sheet.getByRole('button', { name: 'Add points' })).toBeDisabled()
      await shot(a, '6-frozen-staff')

      await d.goto('/portal/rewards')
      await expect(d.getByTestId('rewards-frozen')).toContainText(`Account under review ${stamp}`)
      await expect(d.getByRole('radio', { name: 'Points History' })).toBeChecked()
      for (const name of ['Gift Catalogue', 'My Redemptions', 'My Coupons', 'My Targets', 'My Membership']) await expect(d.getByRole('radio', { name })).toBeVisible()
      await expect(d.getByTestId('tier-badge')).toBeVisible()
      const gifts = await api<{ items: unknown[] }>(dealer, 'get', '/api/v1/portal/rewards/gifts')
      if (gifts.items.length) {
        await d.getByRole('radio', { name: 'Gift Catalogue' }).click()
        await expect(d.getByText('Your rewards are frozen: gifts cannot be asked for now.')).toBeVisible()
        for (const button of await d.getByRole('button', { name: 'Ask for it' }).all()) await expect(button).toBeDisabled()
      }
      await d.getByRole('radio', { name: 'My Membership' }).click()
      await expect(d.getByRole('heading', { name: 'My membership' })).toBeVisible()
      await shot(d, '7-frozen-dealer')

      await d.setViewportSize({ width: 390, height: 844 })
      await d.goto('/portal/rewards')
      await expect(d.getByTestId('rewards-frozen')).toBeVisible()
      await noSideways(d, 'The dealer\'s Rewards page')
      await shot(d, '8-frozen-dealer-390')
      await a.setViewportSize({ width: 390, height: 844 })
      await a.goto('/rewards?tab=points')
      await expect(a.getByRole('button', { name: 'Bulk points' })).toBeVisible()
      // The list too: a page measured while it still shows its loading shapes proves nothing.
      await expect(a.getByText(dealerName).first()).toBeVisible()
      await noSideways(a, 'Partners and their points')
      await shot(a, '9-points-390')
      await a.setViewportSize({ width: 1440, height: 1000 })
    })

    await test.step('unfreezing takes the banner away', async () => {
      const sheet = await openDealer()
      await sheet.getByRole('button', { name: 'Unfreeze rewards' }).click()
      const ask = a.getByRole('dialog', { name: `Unfreeze the rewards of ${dealerName}?` })
      await ask.getByLabel(/Why/).fill('Review done')
      await ask.getByRole('button', { name: 'Unfreeze', exact: true }).click()
      await expect(sheet.getByTestId('member-frozen')).toHaveCount(0)
      await d.setViewportSize({ width: 1440, height: 1000 })
      await d.reload()
      await expect(d.getByTestId('tier-badge')).toBeVisible()
      await expect(d.getByTestId('rewards-frozen')).toHaveCount(0)
    })
  } finally {
    await api(admin, 'put', '/api/v1/rewards/settings', { enabled: before.enabled, approvalLimit: before.approvalLimit })
    await admin.ctx.close()
    await dealer.ctx.close()
  }
})
