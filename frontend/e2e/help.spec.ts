import { test, expect, signIn } from './fixtures'

/** The built-in Help guide: opens from the "?" button, answers how-to questions, sums up the day, respects access. */
test.describe('Help', () => {
  test('answers short and misspelt questions and shows a real summary', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    const open = page.getByRole('button', { name: /help$/i })
    await open.click()
    const panel = page.getByRole('dialog', { name: /help/i })
    await expect(panel).toBeVisible()
    await expect(panel.getByRole('log')).toContainText('I understand short words and spelling mistakes too')
    await expect(panel.getByLabel('Ask a question')).toBeFocused()

    await panel.getByLabel('Ask a question').fill('how to make invocie')
    await panel.getByRole('button', { name: 'Send' }).click()
    await expect(panel.getByRole('log')).toContainText('Make an invoice')
    await expect(panel.getByRole('link', { name: /go to new invoice/i })).toHaveAttribute('href', '/billing/new?type=invoice')

    await panel.getByLabel('Ask a question').fill('qtn')
    await panel.getByLabel('Ask a question').press('Enter')
    await expect(panel.getByRole('log')).toContainText('Create a quotation')

    await panel.getByRole('button', { name: 'All topics' }).last().click()
    await panel.getByRole('button', { name: 'Today summary' }).first().click()
    await expect(panel.getByRole('log')).toContainText('Everyone you can see')
    await expect(panel.getByRole('log')).toContainText('Leads')

    // Esc closes and focus goes back to the button; the transcript survives a reload (sessionStorage).
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(open).toBeFocused()
    await page.reload()
    await page.getByRole('button', { name: /help$/i }).click()
    await expect(page.getByRole('dialog', { name: /help/i }).getByRole('log')).toContainText('Create a quotation')
  })

  test('never offers guides for pages the person cannot use', async ({ page, problems }) => {
    void problems
    await signIn(page, 'tech@demo.local')
    await page.getByRole('button', { name: /help$/i }).click()
    const panel = page.getByRole('dialog', { name: /help/i })
    await expect(panel.getByRole('button', { name: 'Make an invoice' })).toHaveCount(0)
    await panel.getByLabel('Ask a question').fill('run payroll')
    await panel.getByLabel('Ask a question').press('Enter')
    await expect(panel.getByRole('log')).toContainText('I don’t know that one yet')
    await panel.getByLabel('Ask a question').fill('this month summary')
    await panel.getByLabel('Ask a question').press('Enter')
    await expect(panel.getByRole('log')).toContainText('Your own records')
    await expect(panel.getByRole('log')).not.toContainText('Invoices')
  })
})
