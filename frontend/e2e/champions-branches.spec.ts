import { test, expect, signIn, openTodo } from './fixtures'
import type { Page } from '@playwright/test'

/**
 * Who sees Champions and the branch switcher:
 *   Super Admin  → both
 *   Admin staff  → Champions (their branch's people), no branch switcher
 *   everyone else → neither (the API refuses Champions, and ignores a branch they send)
 */
const switcher = (page: Page) => page.getByRole('button', { name: 'Branch', exact: true })
const champions = (page: Page) => page.getByRole('button', { name: 'Champions', exact: true })

test('the Super Admin sees Champions and the branch switcher', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  await openTodo(page)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Here’s your day')
  await expect(champions(page)).toBeVisible()
  await expect(switcher(page)).toBeVisible()
  await switcher(page).click()
  await expect(page.getByRole('menuitem', { name: 'All branches' })).toBeVisible()
  await page.keyboard.press('Escape')
  await champions(page).click()
  await expect(page.getByRole('dialog', { name: 'Yesterday’s champions' })).toBeVisible()
})

test('an Admin staff sees Champions but no branch switcher', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin.avadi@demo.local')
  await openTodo(page)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Here’s your day')
  await expect(champions(page)).toBeVisible()
  await expect(switcher(page)).toHaveCount(0)
})

for (const [who, email] of [['A technician', 'tech@demo.local'], ['A Sales admin', 'salesadmin.avadi@demo.local']] as const) {
  test(`${who} sees neither Champions nor the branch switcher`, async ({ page, problems }) => {
    void problems
    const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
    await signIn(page, email)
    await page.goto('/todo')
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Here’s your day')
    await expect(champions(page)).toHaveCount(0)
    await expect(switcher(page)).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: /champions/i })).toHaveCount(0)
    const authorization = (await authed).headers().authorization
    expect((await page.request.get('/api/v1/champions', { headers: { authorization } })).status()).toBe(403)
  })
}

test('Roles & features offers the five built-in roles, in order, and no extra ones', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  await page.goto('/team')
  await page.getByRole('button', { name: 'Roles & features' }).click()
  const dialog = page.getByRole('dialog', { name: 'Roles & features' })
  await expect(dialog.getByText('No extra roles yet.')).toBeVisible()
  const builtIn = dialog.locator('section').filter({ has: page.getByRole('heading', { name: 'Built-in roles' }) })
  const names = ['Admin staff', 'Sales admin', 'Sales staff', 'Technician staff', 'Support staff']
  const ys: number[] = []
  for (const name of names) {
    const row = builtIn.getByText(name, { exact: true })
    await expect(row).toBeVisible()
    ys.push((await row.boundingBox())!.y)
  }
  expect(ys).toEqual([...ys].sort((a, b) => a - b))
  for (const gone of ['Super Admin', 'Sales Manager', 'Team Leader', 'Support Executive', 'Read-only User']) {
    await expect(builtIn.getByText(gone, { exact: true })).toHaveCount(0)
  }
})
