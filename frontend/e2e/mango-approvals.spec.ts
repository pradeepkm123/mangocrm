import type { Locator, Page } from '@playwright/test'
import { test, expect, signIn, PASSWORD } from './fixtures'

/**
 * Mango's safe foundations, in the app: a level per agent, the pause switch, and the approval queue
 * (an action above the company's level is asked for in chat, approved on the Mango AI page by
 * someone else with their password, and then shows in the activity log).
 */

async function openMango(page: Page) {
  await page.getByRole('button', { name: /help$/i }).click()
  const panel = page.getByRole('dialog', { name: /help/i })
  await expect(panel).toBeVisible()
  return panel
}
const lastBot = (panel: Locator) => panel.locator('[data-msg="bot"]').last()
async function type(panel: Locator, text: string) {
  await panel.getByLabel('Ask a question').fill(text)
  await panel.getByLabel('Ask a question').press('Enter')
}
const mangoPanel = (page: Page) => page.locator('section', { has: page.getByRole('heading', { name: 'Mango AI', exact: true }) })

test.describe('Mango governance', () => {
  test('a level per agent, and the pause switch', async ({ page }) => {
    await signIn(page, 'admin@demo.local')
    await page.goto('/settings')
    const box = mangoPanel(page)
    await box.getByText('Levels per agent and action').click()
    await box.getByLabel('Customers & leads level').selectOption({ label: '0 · How-to only' })
    await box.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Mango AI settings saved')).toBeVisible()

    // The CRM agent is at 0 now: pending enquiries is not a business answer any more.
    const panel = await openMango(page)
    await type(panel, 'Show all pending enquiries')
    await expect(lastBot(panel)).not.toContainText('Pending enquiries:')
    await panel.getByRole('button', { name: /close/i }).first().click()

    await box.getByLabel('Customers & leads level').selectOption({ label: 'As the company (3)' })
    await box.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Mango AI settings saved').first()).toBeVisible()

    // Pause, everywhere at once; then resume.
    await box.getByRole('button', { name: 'Pause Mango' }).click()
    await page.getByRole('dialog', { name: /pause mango/i }).getByRole('button', { name: 'Pause Mango' }).click()
    await expect(page.getByText('Mango is paused', { exact: true })).toBeVisible()
    await expect(box.getByText(/Mango is paused for everyone/)).toBeVisible()
    await page.goto('/mango')
    await expect(page.getByRole('status').filter({ hasText: 'Mango is paused' })).toBeVisible()
    await page.goto('/settings')
    await mangoPanel(page).getByRole('button', { name: 'Resume' }).click()
    await expect(page.getByText('Mango is working again')).toBeVisible()
  })

  test('an action above the level waits for approval, is approved by someone else with a password, and is logged', async ({ browser }) => {
    const finance = await (await browser.newContext()).newPage()
    await signIn(finance, 'finance@demo.local')
    const panel = await openMango(finance)
    // A customer who owes money, from the finance person's own answer.
    await type(panel, 'who owes us money')
    const dues = lastBot(panel)
    await expect(dues).toContainText('Outstanding')
    const who = (await dues.locator('ul li').first().locator('span.font-semibold').first().innerText()).trim()
    expect(who.length).toBeGreaterThan(1)

    // Level 3 does not let Mango record money: it says how to do it, and offers to ask for approval.
    await type(panel, `record a payment of 1 from ${who} by UPI`)
    await panel.getByRole('button', { name: /Ask Mango to do it \(needs approval\)|Ask for approval/ }).click()
    // Several customers with that name: picking one files the request.
    const sent = lastBot(panel)
    await expect(sent).toContainText(/sent for approval|Which/)
    if (!(await sent.textContent())?.includes('sent for approval')) {
      await panel.locator('button', { hasText: who.replace(/^(mr|mrs|ms|dr)\.?\s+/i, '') }).first().click()
    }
    await expect(lastBot(panel)).toContainText('sent for approval')
    await expect(lastBot(panel).getByRole('link', { name: 'Open approvals' })).toBeVisible()

    // The Super Admin approves it, with their password.
    const admin = await (await browser.newContext()).newPage()
    await signIn(admin, 'admin@demo.local')
    await admin.getByRole('link', { name: /Mango AI/ }).first().click()
    await expect(admin).toHaveURL(/\/mango/)
    const card = admin.locator('li', { hasText: 'Record a payment' }).filter({ hasText: /asked/ }).first()
    await expect(card).toBeVisible()
    await expect(card).toContainText('Asked:')
    await expect(card).toContainText(`record a payment of 1 from ${who}`)
    await card.getByPlaceholder('Your password').fill(PASSWORD)
    await card.getByRole('button', { name: 'Record payment' }).click()
    await expect(admin.getByText('Approved and done')).toBeVisible()
    await admin.getByRole('radio', { name: 'Done' }).click()
    await expect(admin.locator('li', { hasText: 'Record a payment' }).first()).toContainText('Done')

    // Both see it: the approver in the company's activity, the person who asked in their own.
    await admin.getByRole('tab', { name: 'Activity' }).click()
    await expect(admin.getByRole('listitem').filter({ hasText: 'Payment recorded' }).first()).toBeVisible()
    await finance.goto('/mango?tab=activity')
    await expect(finance.getByText('Only what Mango did for you')).toBeVisible()
    await expect(finance.getByRole('listitem').filter({ hasText: 'Asked for approval' }).first()).toBeVisible()
    await expect(finance.getByRole('listitem').filter({ hasText: 'Payment recorded' }).first()).toBeVisible()
  })
})
