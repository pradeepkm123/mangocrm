import { test, expect, signIn } from './fixtures'

/**
 * Mango → Forecasts and Mango → Improvements, in the app. Forecasts come from the demo company's
 * records and say what they were worked out from. An improvement switches its rule on only when a
 * person approves it, and is then measured; the rule is switched off again afterwards.
 */
test.describe('Mango: forecasts and improvements', () => {
  test.use({ actionTimeout: 15_000 })
  test('forecasts show their basis; an approved improvement switches its rule on and is measured', async ({ page }) => {
    test.setTimeout(120_000)
    const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
    await signIn(page, 'admin@demo.local')
    const h = { headers: { authorization: (await authed).headers().authorization } }
    let ruleKey = ''
    try {
      await page.goto('/mango?tab=forecasts')
      await expect(page.getByRole('heading', { name: 'When stock runs out' })).toBeVisible()
      await expect(page.getByText(/At the speed of the last 30 days: sales and materials given to jobs in MangoFlo, less returns/)).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Who may pay late' })).toBeVisible()
      await expect(page.getByText(/A score out of 100 from how long the oldest overdue invoice has waited/)).toBeVisible()
      const leads = page.getByRole('region', { name: 'Enquiries by stage' })
      await expect(leads).toContainText('New Enquiry')
      await expect(leads).toContainText('Figures: how many · days in the stage.')
      // The page and the API agree on the soonest run-out.
      const stock = (await (await page.request.get('/api/v1/forecast/stock?days=30', h)).json()).data
      const soonest = stock.items.find((p: { daysLeft: number | null }) => p.daysLeft != null)
      if (soonest) await expect(page.getByRole('list', { name: 'Stock run-out' }).getByRole('listitem').first()).toContainText(soonest.name)
      await page.getByRole('radio', { name: '60 days' }).click()
      await expect(page.getByText(/At the speed of the last 60 days/)).toBeVisible()

      // Improvements: proposed from the figures; nothing changes until approval.
      await page.goto('/mango?tab=improvements')
      await page.getByRole('button', { name: 'Look for improvements' }).click()
      const list = page.getByRole('list', { name: 'Improvement proposals' })
      const waiting = list.getByRole('listitem').filter({ hasText: 'Waiting for approval' }).first()
      await expect(waiting).toBeVisible()
      const title = (await waiting.locator('b').first().textContent()) || ''
      const proposals = (await (await page.request.get('/api/v1/improvements', h)).json()).data
      const p = proposals.find((x: { title: string; status: string }) => x.title === title && x.status === 'proposed')
      ruleKey = p.rule
      const before = (await (await page.request.get('/api/v1/rules', h)).json()).data
      const ruleOf = (d: { rules: { key: string; on: boolean }[] }) => d.rules.find((r) => r.key === ruleKey)
      expect(ruleOf(before)?.on).toBe(false)

      await waiting.getByRole('button', { name: 'Approve and switch on' }).click()
      const card = list.getByRole('listitem', { name: title })
      await expect(card).toContainText('Measuring')
      await expect(card).toContainText('When it was approved')
      await expect(card).toContainText(/Measured twice a day until/)
      expect(ruleOf((await (await page.request.get('/api/v1/rules', h)).json()).data)?.on).toBe(true)
      await card.getByRole('button', { name: 'Measure now' }).click()
      await expect(card).toContainText('Latest reading')
      await expect(card).toContainText('Change')
    } finally {
      // Leave the demo company's rules as they were.
      if (ruleKey) await page.request.put(`/api/v1/rules/${ruleKey}`, { ...h, data: { on: false } })
    }
  })
})
