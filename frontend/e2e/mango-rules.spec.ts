import type { Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * Mango's workflow rules and the AI Command Centre, in the app: the Super Admin switches rules on,
 * checks the records now, a rule that acts proposes its to-dos in Approvals (the company is below
 * level 5), and the Command Centre shows the figures exactly as the server counted them.
 */

// "Low stock" must not also match the card "Low stock at a partner".
const card = (page: Page, name: string) => page.locator('section', { has: page.getByRole('heading', { name: new RegExp(`^${name}(?! at )`) }) })

/** Sets a rule's switch (a run that stopped half-way may have left it either way). */
async function switchOn(page: Page, name: string) {
  const sw = card(page, name).getByRole('switch', { name: `${name} rule on` })
  if ((await sw.getAttribute('aria-checked')) !== 'true') await sw.click()
  await expect(sw).toHaveAttribute('aria-checked', 'true')
}

/** Sets the rule's "also act" switch (Low stock plans a purchase request unless it is off). */
async function setAct(page: Page, name: string, label: string, on: boolean) {
  const sw = card(page, name).getByRole('switch', { name: label })
  if ((await sw.getAttribute('aria-checked')) !== String(on)) await sw.click()
  await expect(sw).toHaveAttribute('aria-checked', String(on))
}

async function switchOff(page: Page, name: string) {
  const sw = card(page, name).getByRole('switch', { name: `${name} rule on` })
  if ((await sw.getAttribute('aria-checked')) === 'true') {
    await sw.click()
    await expect(sw).toHaveAttribute('aria-checked', 'false')
  }
}

test.describe('Mango rules and the Command Centre', () => {
  test.use({ actionTimeout: 15_000 })
  test('rules are switched on and checked; one that acts proposes; the Command Centre counts from the records', async ({ page }) => {
    test.setTimeout(120_000)
    const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
    await signIn(page, 'admin@demo.local')
    const h = { headers: { authorization: (await authed).headers().authorization } }
    // An invoice of its own, 10 days past its due date, so every run has a new finding.
    const stamp = Date.now()
    const due = new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10)
    const cust = (await (await page.request.post('/api/v1/customers', { ...h, data: { name: `Rule Check ${stamp}`, phone: `9${String(stamp).slice(-9)}` } })).json()).data
    const inv = (await (await page.request.post('/api/v1/billing/docs', { ...h, data: { type: 'invoice', customerId: cust.id, dueDate: due, items: [{ name: 'Rule check item', qty: 1, unitPrice: 1000, gstRate: 18 }] } })).json()).data
    expect(inv.number).toBeTruthy()
    await page.goto('/mango?tab=rules')
    const low = card(page, 'Low stock')
    await expect(low).toContainText('When it happens, and every 30 minutes')
    // One card for every rule the server lists: the events of the brief, service SLAs, blocked to-dos, targets at risk, the partner network and
    // the reminders before a due date ("Invoice due soon" among them). A fixed number went stale each time a rule was added.
    const listed = ((await (await page.request.get('/api/v1/rules', h)).json()).data as { rules: unknown[] }).rules.length
    expect(listed).toBeGreaterThanOrEqual(18)
    await expect(page.locator('section h3')).toHaveCount(listed)
    await expect(card(page, 'Invoice due soon')).toContainText('First reminder (days before the due date)')
    try {
      await switchOn(page, 'Low stock')
      // Low stock also plans a purchase request (for approval) unless that is off: here it only tells.
      await setAct(page, 'Low stock', 'Also plan the purchase request', false)
      await expect(low.getByText('Tells people', { exact: true })).toBeVisible()
      await expect(low).toContainText('Works as Priya Raman')
      await low.getByRole('button', { name: 'Check now' }).click()
      await expect(page.getByText(/^(Found \d+|Checked: nothing found)/).first()).toBeVisible()
      // What it found is listed on the rule, each told to the people who restock.
      await expect(low.getByText('Told people').first()).toBeVisible()

      const pay = card(page, 'Overdue payment')
      await switchOn(page, 'Overdue payment')
      await expect(pay.getByText('Proposes for approval', { exact: true })).toBeVisible()
      const daysField = pay.getByLabel('Days past the due date')
      await daysField.fill((await daysField.inputValue()) === '8' ? '9' : '8')
      await pay.getByRole('button', { name: 'Save' }).click()
      await expect(page.getByText('Overdue payment: saved')).toBeVisible()
      await pay.getByRole('button', { name: 'Check now' }).click()
      await expect(page.getByText(/^Found \d+: \d+ proposed/).first()).toBeVisible()
      // Approvers are alerted at once about the new proposal. (A fresh demo has other overdue invoices:
      // they are proposed together, so the alert may name the batch rather than this invoice.)
      const alert = page.getByRole('dialog', { name: /Approval needed/ })
      await expect(alert).toContainText(/follow-up to-do/)
      await alert.getByRole('button', { name: 'Later' }).click()
      const mine = pay.locator('li').filter({ hasText: inv.number })
      await expect(mine.getByText('Waiting for approval')).toBeVisible()
      await expect(mine).toContainText('10 days past its due date')

      // The proposal waits in Approvals, from a Mango rule, until a person decides.
      await mine.getByRole('link', { name: 'Open the proposal' }).click()
      await expect(page).toHaveURL(/tab=approvals&id=/)
      const request = page.locator('li').filter({ hasText: inv.number }).filter({ has: page.getByRole('button', { name: 'Don’t approve' }) })
      await expect(request).toContainText('A Mango rule asked')
      await expect(request).toContainText(/Why: Rule “Overdue payment”/)
      await request.getByRole('button', { name: 'Don’t approve' }).click()
      await expect(page.getByText('Not approved').first()).toBeVisible()
      // The rule shows what became of it.
      await page.goto('/mango?tab=rules')
      await expect(card(page, 'Overdue payment').locator('li').filter({ hasText: inv.number }).getByText('Not approved')).toBeVisible()

      // The Command Centre shows the server's own counts.
      const counted = page.waitForResponse((r) => r.url().includes('/api/v1/rules/centre') && r.ok())
      await page.goto('/mango?tab=centre')
      const centre = (await (await counted).json()).data as { rules: { on: number; total: number }; watch: { key: string; label: string; value: number }[] }
      expect(centre.rules.on).toBe(2)
      await expect(page.getByText(`2 of ${centre.rules.total}`)).toBeVisible()
      await expect(page.getByRole('heading', { name: 'What the rules watch' })).toBeVisible()
      for (const w of centre.watch.filter((x) => ['stock_low', 'stock_out', 'leads_today', 'todos_late'].includes(x.key))) {
        await expect(page.getByRole('link', { name: new RegExp(`^${w.label}\\s*${w.value.toLocaleString('en-IN')}`) })).toBeVisible()
      }
      await expect(page.getByRole('heading', { name: 'Rules lately' })).toBeVisible()
      await expect(page.getByText(/^(Low stock|Out of stock|Collect)/).first()).toBeVisible()
    } finally {
      await page.goto('/mango?tab=rules')
      await setAct(page, 'Low stock', 'Also plan the purchase request', true)
      await switchOff(page, 'Low stock')
      await switchOff(page, 'Overdue payment')
      const days = card(page, 'Overdue payment').getByLabel('Days past the due date')
      if ((await days.inputValue()) !== '7') {
        await days.fill('7')
        await card(page, 'Overdue payment').getByRole('button', { name: 'Save' }).click()
        await expect(page.getByText('Overdue payment: saved').first()).toBeVisible()
      }
      expect((await page.request.post(`/api/v1/billing/docs/${inv.id}/status`, { ...h, data: { status: 'Cancelled' } })).ok()).toBe(true)
    }
  })
})
