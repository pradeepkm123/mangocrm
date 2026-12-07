import { readFileSync } from 'node:fs'
import { test, expect, signIn } from './fixtures'

test('an admin downloads a backup from Settings', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  await page.goto('/settings')
  const panel = page.locator('section', { has: page.getByRole('heading', { name: 'Backup' }) })
  const [file] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Download backup' }).click()])
  expect(file.suggestedFilename()).toMatch(/^backup-\d{4}-\d{2}-\d{2}\.zip$/)
  const bytes = readFileSync(await file.path())
  expect(bytes.subarray(0, 2).toString()).toBe('PK') // a ZIP archive
  expect(bytes.length).toBeGreaterThan(2000)
  await expect(panel.getByText(/Last backup:/)).toBeVisible()
  await expect(panel.getByText(/rows/)).toBeVisible()
})
