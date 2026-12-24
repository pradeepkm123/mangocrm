import { test, expect, signIn } from './fixtures'

/**
 * Mango → Targets and Mango → Knowledge, in the app: an objective's progress comes from the records;
 * "Plan it with Mango" files to-dos for approval and nothing is given out until a person approves.
 * A question to the company's documents is answered with the document named; an unknown one is not.
 */
test.describe('Mango: targets and knowledge', () => {
  test.use({ actionTimeout: 15_000 })
  test('objective → plan for approval → approved to-dos; answers name their document', async ({ page }) => {
    test.setTimeout(120_000)
    const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
    await signIn(page, 'admin@demo.local')
    const h = { headers: { authorization: (await authed).headers().authorization } }
    const stamp = Date.now()
    const name = `Year-end push ${stamp}`
    let objectiveId = ''
    try {
      await page.goto('/mango?tab=targets')
      // The demo company's own objectives are there, with live progress.
      const list = page.getByRole('list', { name: 'Objectives' })
      await expect(list.getByRole('listitem').first()).toContainText('of ₹')

      await page.getByRole('button', { name: 'New objective' }).click()
      const form = page.getByRole('dialog', { name: 'New objective' })
      await form.getByLabel('Name').fill(name)
      await form.getByLabel('Target (₹)').fill('99999999')
      await form.getByRole('button', { name: 'Set objective' }).click()
      const card = list.getByRole('listitem', { name })
      await expect(card).toContainText('Sales (invoiced) · Whole company')
      await expect(card).toContainText('Worked out from the records just now.')
      await expect(card.getByRole('meter', { name: `${name} progress` })).toBeVisible()
      objectiveId = (await (await page.request.get('/api/v1/objectives', h)).json()).data.find((o: { title: string }) => o.title === name).id

      // Plan it: the to-dos wait in Approvals; none exists before approval.
      await card.getByRole('button', { name: 'Plan it with Mango' }).click()
      // Approvers are alerted at once; the alert opens the queue.
      const alert = page.getByRole('dialog', { name: `Approval needed: Plan for “${name}”: 8 to-dos` })
      await alert.getByRole('button', { name: 'Open approvals' }).click()
      const ask = page.getByRole('listitem').filter({ hasText: `Plan for “${name}”` })
      await expect(ask).toContainText('Give these to-dos?')
      await ask.getByRole('button', { name: 'Give the to-dos' }).click()
      await expect(page.getByText('Approved and done')).toBeVisible()
      // It leaves the waiting list; the approval records what was given out.
      await expect(ask).toHaveCount(0)
      const done = (await (await page.request.get('/api/v1/assist/approvals?status=done', h)).json()).data.items.find((r: { title: string }) => r.title.includes(name))
      expect(done).toMatchObject({ status: 'done', result: 'Done. 8 to-dos given out.' })

      // Knowledge: the demo documents answer, naming the document; an unknown question gets no answer.
      await page.getByRole('tab', { name: 'Knowledge' }).click()
      await expect(page.getByRole('list', { name: 'Documents' })).toContainText('Returns and refunds')
      await page.getByLabel('Question').fill('How many days does a refund take?')
      await page.getByRole('button', { name: 'Ask', exact: true }).click()
      const answer = page.getByRole('region', { name: 'Answer' })
      await expect(answer).toContainText('within 5 working days')
      await expect(answer).toContainText('Source: “Returns and refunds”, version 1')
      await answer.getByRole('button', { name: '“Returns and refunds”' }).click()
      await expect(page.getByRole('dialog', { name: 'Returns and refunds' })).toContainText('Installation and cabling charges are not refunded')
      await page.keyboard.press('Escape')
      await page.getByLabel('Question').fill('zebra crossing paint colour')
      await page.getByRole('button', { name: 'Ask', exact: true }).click()
      await expect(page.getByRole('status').filter({ hasText: 'None of the company’s documents answers that.' })).toBeVisible()
    } finally {
      if (objectiveId) await page.request.delete(`/api/v1/objectives/${objectiveId}`, h)
    }
  })
})
