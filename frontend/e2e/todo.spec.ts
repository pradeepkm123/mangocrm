import { test, expect, signIn } from './fixtures'

test.describe('to-do extras', () => {
  test('write a day note with a checklist, then tick it from the card', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    await page.goto('/todo')
    await page.getByRole('button', { name: 'New note' }).click()
    const dialog = page.getByRole('dialog')
    const title = `E2E note ${Date.now()}`
    await dialog.getByLabel('Title').fill(title)
    await dialog.getByRole('button', { name: 'Checklist' }).click()
    await dialog.getByRole('textbox', { name: 'Note', exact: true }).pressSequentially('Buy cables')
    await expect(dialog.getByText('Saved')).toBeVisible({ timeout: 5000 })
    await dialog.getByRole('button', { name: 'Done' }).click()
    const card = page.locator('li', { hasText: title })
    await expect(card).toBeVisible()
    const box = card.getByRole('checkbox', { name: /Buy cables/ })
    await box.check()
    await expect(box).toBeChecked()
    await page.reload()
    await expect(page.locator('li', { hasText: title }).getByRole('checkbox', { name: /Buy cables/ })).toBeChecked()
  })

  test('typed reminder is parsed, checked and saved as a to-do', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    await page.goto('/todo')
    await page.getByRole('button', { name: 'Speak a reminder' }).click()
    const dialog = page.getByRole('dialog')
    const what = `call auditor ${Date.now() % 100000}`
    await dialog.getByLabel('Reminder').fill(`tomorrow at 11:15 am ${what}`)
    await dialog.getByRole('button', { name: 'Next' }).click()
    await expect(dialog.getByLabel('Time')).toHaveValue('11:15')
    await expect(dialog.getByLabel('Reminder')).toHaveValue(new RegExp(what, 'i'))
    await dialog.getByRole('button', { name: 'Save reminder' }).click()
    await expect(dialog).toBeHidden()
    // It appears on tomorrow's list.
    const tomorrow = await page.evaluate(() => new Date(Date.now() + 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }))
    await page.goto(`/todo?date=${tomorrow}`)
    await expect(page.getByText(new RegExp(what, 'i'))).toBeVisible()
  })
})
