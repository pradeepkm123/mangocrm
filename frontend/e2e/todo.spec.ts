import { test, expect, signIn, openTodo } from './fixtures'
import type { Page } from '@playwright/test'

/** Deletes a to-do from its "…" menu, so tests leave the demo data as they found it. */
async function deleteTask(page: Page, title: RegExp) {
  await page.getByRole('button', { name: new RegExp(`^More for ".*${title.source}`, title.flags) }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByText(title)).toHaveCount(0)
}

test.describe('to-do extras', () => {
  test('write a day note with a checklist, then tick it from the card', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    await openTodo(page)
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
    await expect(page.locator('li', { hasText: title })).toContainText('1 of 1 done')
    // The whole card opens the note; deleting it there leaves the demo data as it was.
    await page.getByRole('button', { name: `Open note: ${title}` }).click({ position: { x: 24, y: 16 } }) // the title row
    await page.getByRole('dialog').getByRole('button', { name: 'Delete note' }).click()
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(page.locator('li', { hasText: title })).toHaveCount(0)
  })

  test('typed reminder is parsed, checked and saved as a to-do', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    await openTodo(page)
    await page.getByRole('button', { name: 'Say a reminder' }).click()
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
    await deleteTask(page, new RegExp(what, 'i'))
  })

  test('a to-do from an earlier day shows under Overdue and moves to today from its menu', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    await openTodo(page)
    const title = `E2E overdue ${Date.now() % 100000}`
    const twoDaysAgo = await page.evaluate(() => new Date(Date.now() - 2 * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }))
    await page.getByRole('button', { name: 'Add task' }).first().click()
    const form = page.getByRole('dialog')
    await form.getByLabel('Task').fill(title)
    await form.getByLabel('Date').fill(twoDaysAgo)
    await form.getByRole('button', { name: /Save/ }).click()
    await expect(form).toBeHidden()
    const overdue = page.getByRole('region', { name: 'Overdue' })
    await expect(overdue.getByText(title)).toBeVisible()
    await overdue.getByRole('button', { name: `More for "${title}"` }).click()
    await page.getByRole('menuitem', { name: 'Move to today' }).click()
    await expect(page.getByRole('region', { name: 'Tasks' }).getByText(title)).toBeVisible()
    await deleteTask(page, new RegExp(title))
  })

  test('champions open from the chip and switch periods', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    await openTodo(page)
    await page.getByRole('button', { name: 'Champions' }).click()
    const dialog = page.getByRole('dialog', { name: 'Yesterday’s champions' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('radio', { name: 'This month' }).click()
    await expect(page.getByRole('dialog', { name: 'This month’s champions' })).toBeVisible()
    await page.getByRole('button', { name: 'Great!' }).click()
    await expect(page.getByRole('dialog')).toBeHidden()
  })
})
