import { test, expect } from './fixtures'
import type { Page } from '@playwright/test'

const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL || ''
const OWNER_PASSWORD = process.env.E2E_OWNER_PASSWORD || ''

async function signInAs(page: Page, email: string, password: string) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').and(page.locator('input')).fill(password)
  await page.getByRole('button', { name: /sign in/i }).click()
}

test('owner creates a company; its admin deletes it; the owner restores it', async ({ page, browser, problems }) => {
  test.skip(!OWNER_EMAIL || !OWNER_PASSWORD, 'Set E2E_OWNER_EMAIL and E2E_OWNER_PASSWORD to the platform owner login')
  const name = `E2E Close ${Date.now() % 1e6}`
  const email = `close-${Date.now()}@example.com`
  const password = 'Start1234x'

  // The platform owner creates the company.
  const ownerCtx = await browser.newContext()
  const owner = await ownerCtx.newPage()
  await signInAs(owner, OWNER_EMAIL, OWNER_PASSWORD)
  await expect(owner).not.toHaveURL(/\/login/)
  await owner.getByRole('link', { name: 'Companies' }).click()
  await owner.getByRole('button', { name: 'New company' }).click()
  const d = owner.getByRole('dialog', { name: 'New company' })
  await d.getByLabel('Company name').fill(name)
  await d.getByLabel('Owner name').fill('Closing Owner')
  await d.getByLabel('Login email').fill(email)
  await d.getByLabel('Password').fill(password)
  await d.getByRole('button', { name: 'Create company' }).click()
  await expect(d).toBeHidden()
  await expect(owner.getByText(name, { exact: true })).toBeVisible()

  // Its admin deletes the company account from Settings → Delete my account.
  await signInAs(page, email, password)
  await expect(page).not.toHaveURL(/\/login/)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Delete company account…' }).click()
  const c = page.getByRole('dialog', { name: `Delete ${name}?` })
  await c.getByLabel('Your password').fill(password)
  const del = c.getByRole('button', { name: 'Delete company account' })
  await expect(del).toBeDisabled()
  await c.getByLabel(/Type .* to confirm/).fill(name)
  await del.click()
  await expect(page).toHaveURL(/\/login/)
  await signInAs(page, email, password)
  await expect(page.getByText('This organization has been deleted')).toBeVisible()
  // That refused sign-in is the expected 403; any other console error still fails the test.
  const refused = problems.findIndex((p) => p.includes('status of 403'))
  expect(refused).toBeGreaterThanOrEqual(0)
  problems.splice(refused, 1)

  // The owner restores it; signing in works again.
  await owner.reload()
  await owner.getByRole('button', { name: `Restore ${name}` }).click()
  await expect(owner.getByRole('button', { name: `Restore ${name}` })).toBeHidden()
  await ownerCtx.close()
  await signInAs(page, email, password)
  await expect(page).not.toHaveURL(/\/login/)
})
